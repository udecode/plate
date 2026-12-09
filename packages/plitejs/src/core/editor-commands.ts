import {
  refusesReadOnlyNodeSelection,
  refusesReadOnlyWrite,
} from '../editor/element-read-only';
import {
  type ContentSlice,
  type EditorCommand,
  type EditorCommandPlace,
  type EditorStateView,
  type EditorToggleBlockOptions,
  type EditorToggleMarkOptions,
  type EditorTransactionSpecBuilder,
  type NodeTarget,
  type TextTarget,
  void as editorVoid,
} from '../interfaces/editor';
import type { Location } from '../interfaces/location';
import {
  type Descendant,
  type Node,
  NodeApi,
  type NodeProps,
  type NodeTypeSelector,
} from '../interfaces/node';
import { PathApi } from '../interfaces/path';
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
  hasNonInclusiveEndMarks,
  setNextKeyMarks,
  typesAtSelection,
} from '../transforms-text/insert-text';
import type { TextUnit } from '../types/types';
import {
  defineCommand,
  registerCommandFanout,
  registerCommandInputNormalizer,
  registerCommandProbeEligibility,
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
import { toLensViewSelection } from './lens-host';
import {
  asBlockEntries,
  getCurrentNodeSelection,
  getNodeSelectionReplacement,
  replaceSelectedBlocks,
} from './node-selection';
import {
  getCurrentMarks,
  getCurrentSelection,
  getEditorUpdateRoot,
  getSetSite,
  getTypedMarks,
  peekImplicitTarget,
  withHistoryTextInsertIntent,
} from './public-state';
import { fanoutMultiRangeReplaceSlice } from './replace-slice-fanout';
import { refuseCrossing } from './set-root';
import { notePasteLoss, planPaste, writePaste } from './slice-landing';
import { readLastCommitAnnotation } from './transaction-values';
import { preservesSelectionForExplicitTarget } from './update-root-selection';
import {
  blockReplacing,
  canApplyCommandWholeBlockLanding,
  getConsistentBlockTextMarks,
  getFullBlockTextReplacement,
  LINE_BREAK_PATTERN,
  readLandingRange,
  readRangeLanding,
  readWholeBlockLanding,
  tripleClickedBlock,
  typesInPlace,
  writeFullBlockTextReplacement,
  writeWholeBlockLanding,
} from './whole-block-landing';

export { readWholeBlockLanding, tripleClickedBlock };

const equalsInRoot = (point: Point | undefined, target: Point) => {
  if (!point) return false;

  return PointApi.equals(
    point.root === undefined && target.root !== undefined
      ? { ...point, root: target.root }
      : point,
    target
  );
};

type CommandStateView = EditorStateView;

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

  // The live target is canonical; a lens view's state and transaction read
  // lens paths.
  return toLensViewSelection(
    editor,
    peekImplicitTarget(editor) ?? getCurrentSelection(editor)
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

type AddMarkCommand = {
  key: string;
  value: unknown;
};

type CollapseSelectionCommand = {
  options?: SelectionCollapseOptions;
};

export type DeleteCommand = {
  direction: 'backward' | 'forward';
  unit: TextUnit;
};

/** Input for the `slice.delete` command. */
type DeleteSliceCommand = {
  at?: TextTarget;
  direction: 'backward' | 'forward';
};

type InsertNodesCommand = {
  nodes: Descendant | readonly Descendant[];
  options?: CommandTargetOptions<
    NodeInsertNodesOptions<Node, NodeTypeSelector | undefined>
  >;
};

type InsertTextCommand = {
  options?: CommandTargetOptions<TextInsertTextOptions, TextTarget>;
  text: string;
};

type MoveSelectionCommand = {
  options?: SelectionMoveOptions;
};

type RemoveMarkCommand = {
  key: string;
};

export type RemoveNodesCommand = {
  options?: CommandTargetOptions<NodeRemoveNodesOptions>;
};

type SelectCommand = {
  target: EditorSelection | Location;
};

export type SetNodesCommand = {
  options?: CommandTargetOptions<NodeSetNodesOptions>;
  props: Partial<NodeProps>;
};

type SetSelectionCommand = {
  props: Partial<Range>;
};

export type ReplaceSliceCommand = {
  options?: CommandTargetOptions<TextInsertFragmentOptions, TextTarget>;
  slice: ContentSlice;
};

type ToggleMarkCommand = {
  key: string;
  options?: EditorToggleMarkOptions;
  value: unknown;
};

type ToggleBlockCommand = {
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
    build: ({ input, state }) =>
      state.transaction((tx) => {
        const options = { unit: input.unit };

        if (input.direction === 'backward') {
          tx.text.deleteBackward(options);
        } else {
          tx.text.deleteForward(options);
        }
      }),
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
      const at =
        SelectionApi.isNode(target) ||
        SelectionApi.isGrid(target) ||
        SelectionApi.isMultiRange(target) ||
        SelectionApi.isRecord(target)
          ? undefined
          : target;
      const range = readLandingRange(state, target);
      const root = rootOrUpdateRoot(range?.anchor.root ?? range?.focus.root);

      if (SelectionApi.isMultiRange(target)) {
        const activeEditor = getActiveCommandEditor();

        for (const member of target.ranges) {
          refuseCrossing(
            getSetSite(activeEditor),
            member,
            rootOrUpdateRoot(member.anchor.root ?? member.focus.root)
          );
        }
      } else if (range) {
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
            writeFullBlockTextReplacement(tx, replacement, {
              preserveNullSelection: getCurrentSelection(activeEditor) === null,
              preservesSelection,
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
  }),
  transposeCharacter: defineCommand('text.transpose', {
    build: ({ state }) => {
      if (getCurrentNodeSelection(state)) return false;

      const selection = state.selection();

      if (
        !selection ||
        !RangeApi.isRange(selection) ||
        !RangeApi.isCollapsed(selection)
      ) {
        return false;
      }

      const activeEditor = getActiveCommandEditor();

      if (refusesReadOnlyWrite(activeEditor, selection)) return false;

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
        !PathApi.equals(middle.path, end.path) ||
        refusesReadOnlyWrite(activeEditor, { anchor: start, focus: end })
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

registerCommandInputNormalizer(editorCommands.replaceSlice, (input) =>
  Object.freeze({
    ...input,
    slice: ContentSliceValue.fromJSON(input.slice),
  })
);
registerCommandFanout(
  editorCommands.replaceSlice,
  fanoutMultiRangeReplaceSlice
);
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
registerCommandProbeEligibility(
  editorCommands.insertText,
  ({ input, state }) => {
    if (input.options?.at === undefined && getCurrentNodeSelection(state)) {
      return false;
    }
    if (getExplicitReplacementMarks(input.options)) return false;
    if (LINE_BREAK_PATTERN.test(input.text)) return false;

    const target = readCommandTarget(state, input.options?.at);
    const range = readLandingRange(state, target);

    if (!range || !RangeApi.isCollapsed(range)) return false;

    const activeEditor = getActiveCommandEditor();

    if (
      (!input.options?.voids &&
        editorVoid(activeEditor, { at: range.anchor })) ||
      refusesReadOnlyWrite(activeEditor, range)
    ) {
      return false;
    }

    const leaf = state.nodes.get(range.anchor.path)?.[0];

    if (!leaf || typeof (leaf as { text?: unknown }).text !== 'string') {
      return false;
    }

    const leafText = (leaf as { text: string }).text;

    if (
      typesAtSelection(activeEditor, {
        at: range,
        marks: input.options?.marks,
      })
    ) {
      if (
        getCurrentMarks(activeEditor) !== null ||
        getTypedMarks(activeEditor) !== null ||
        (range.anchor.offset === leafText.length &&
          leafText.length > 0 &&
          hasNonInclusiveEndMarks(activeEditor, range.anchor))
      ) {
        return false;
      }
    } else if (
      input.options?.at == null &&
      input.options?.marks === false &&
      getCurrentMarks(activeEditor) !== null
    ) {
      return false;
    }

    return limitTextInsert(state, input.text, { at: range }) === input.text;
  }
);
