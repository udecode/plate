import { editorCommands } from '../../core/editor-commands';
import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import { isEditorDryRun, peekOwnerStore } from '../../core/owner-store';
import { definePlugin } from '../../core/plugin-definition';
import { createEditor } from '../../create-editor';
import type { Editor, PluginInput } from '../../interfaces/editor';
import type { Descendant } from '../../interfaces/node';
import type { Point } from '../../interfaces/point';
import { type Range, RangeApi } from '../../interfaces/range';
import { SelectionApi } from '../../interfaces/selection';
import { WorkspaceError } from '../errors';
import type { WorkspaceUndoManager } from '../history/undo-types';
import type {
  CreateMultiBufferOptions,
  MultiBufferEditRefusal,
  MultiBufferRangeEdit,
} from './multibuffer-helpers';
import type {
  MultiBufferProjector,
  MultiBufferRuntimeState,
} from './multibuffer-projection';

type MultiBufferBridgeEditHelpers = Readonly<{
  buildMultiCursorDeleteRange: (
    children: readonly Descendant[],
    point: Point,
    direction: 'backward' | 'forward'
  ) => Range | null;
  isCollapsedAtExcerptBoundary: (
    range: Range,
    direction: 'backward' | 'forward',
    children: readonly Descendant[]
  ) => MultiBufferEditRefusal | null;
  rejectAroundUnavailable: (dryRun: boolean) => boolean;
  runAroundReplaceRanges: (
    state: any,
    edits: readonly MultiBufferRangeEdit[],
    isMultiCursor: boolean
  ) => any;
  spansMultipleExcerpts: (range: Range) => boolean;
  withCommandOwner: (
    state: any,
    selection: Range | null,
    next: {
      (): any;
      after: (prefix: any) => any;
    }
  ) => any;
}>;

const mapWorkspaceUndoResult = (
  result: Awaited<ReturnType<WorkspaceUndoManager['undo']>>
) => {
  switch (result.status) {
    case 'applied': {
      return Object.freeze({ status: 'applied' as const });
    }
    case 'empty': {
      return Object.freeze({ status: 'empty' as const });
    }
    case 'busy': {
      return Object.freeze({ status: 'busy' as const });
    }
    case 'blocked': {
      return Object.freeze({
        reason: 'workspace-undo-blocked',
        status: 'blocked' as const,
      });
    }
    default: {
      return Object.freeze({ status: 'failed' as const });
    }
  }
};

export const createMultiBufferCompositeEditor = <
  TSourceEditor extends EditorRuntimeCarrier,
  TCompositeEditor extends Editor,
>(
  state: MultiBufferRuntimeState<TSourceEditor, TCompositeEditor>,
  options: CreateMultiBufferOptions<TSourceEditor, TCompositeEditor>,
  projector: MultiBufferProjector,
  editHelpers: MultiBufferBridgeEditHelpers
) => {
  const {
    buildMultiCursorDeleteRange,
    isCollapsedAtExcerptBoundary,
    rejectAroundUnavailable,
    runAroundReplaceRanges,
    spansMultipleExcerpts,
    withCommandOwner,
  } = editHelpers;

  const multiBufferPlugin = definePlugin('workspaceMultiBuffer', {
    activate() {
      state.pluginInstalled = true;
    },
    commands: ({ around }) => [
      around(editorCommands.delete, ({ input, next, state: cmdState }) => {
        if (state.reconcilingComposite) return next();
        const dryRun = isEditorDryRun(state.compositeEditor);

        if (rejectAroundUnavailable(dryRun)) return false;

        const sel = cmdState.selection.value();

        if (sel && SelectionApi.isMultiRange(sel)) {
          const edits: MultiBufferRangeEdit[] = [];
          const { children } = cmdState.value();

          for (const range of sel.ranges) {
            if (RangeApi.isExpanded(range)) {
              edits.push({ range, text: '' });
            } else {
              const boundary = isCollapsedAtExcerptBoundary(
                range,
                input.direction,
                children
              );

              if (boundary) {
                if (!dryRun) projector.notifyRefusal(boundary);

                return false;
              }
              const deleteRange = buildMultiCursorDeleteRange(
                children,
                range.anchor,
                input.direction
              );

              if (deleteRange) {
                edits.push({ range: deleteRange, text: '' });
              }
            }
          }
          if (edits.length > 0) {
            return runAroundReplaceRanges(cmdState, edits, true);
          }

          return false;
        }

        if (sel && RangeApi.isRange(sel)) {
          if (RangeApi.isExpanded(sel) && spansMultipleExcerpts(sel)) {
            return runAroundReplaceRanges(
              cmdState,
              [{ range: sel, text: '' }],
              false
            );
          }
          const boundary = isCollapsedAtExcerptBoundary(
            sel,
            input.direction,
            cmdState.value().children
          );

          if (boundary) {
            if (!dryRun) projector.notifyRefusal(boundary);

            return false;
          }

          return withCommandOwner(cmdState, sel, next);
        }

        return next();
      }),
      around(editorCommands.deleteSlice, ({ input, next, state: cmdState }) => {
        if (state.reconcilingComposite) return next();
        const dryRun = isEditorDryRun(state.compositeEditor);

        if (rejectAroundUnavailable(dryRun)) return false;

        const sel = cmdState.selection();
        const explicitAt = input.at;
        const target =
          explicitAt && RangeApi.isRange(explicitAt)
            ? explicitAt
            : sel && RangeApi.isRange(sel)
              ? sel
              : null;

        if (
          target &&
          RangeApi.isExpanded(target) &&
          spansMultipleExcerpts(target)
        ) {
          return runAroundReplaceRanges(
            cmdState,
            [{ range: target, text: '' }],
            false
          );
        }

        return withCommandOwner(
          cmdState,
          explicitAt === undefined ? target : null,
          next
        );
      }),
      around(editorCommands.insertText, ({ input, next, state: cmdState }) => {
        if (state.reconcilingComposite) return next();
        const dryRun = isEditorDryRun(state.compositeEditor);

        if (rejectAroundUnavailable(dryRun)) return false;

        const explicitAt = input.options?.at;
        const sel = cmdState.selection.value();

        if (explicitAt === undefined && sel && SelectionApi.isMultiRange(sel)) {
          return runAroundReplaceRanges(
            cmdState,
            sel.ranges.map((range) => ({
              range,
              text: input.text,
            })),
            true
          );
        }

        const target =
          explicitAt && RangeApi.isRange(explicitAt)
            ? explicitAt
            : explicitAt === undefined && sel && RangeApi.isRange(sel)
              ? sel
              : null;

        if (
          target &&
          RangeApi.isExpanded(target) &&
          spansMultipleExcerpts(target)
        ) {
          return runAroundReplaceRanges(
            cmdState,
            [{ range: target, text: input.text }],
            false
          );
        }

        return withCommandOwner(
          cmdState,
          explicitAt === undefined ? target : null,
          next
        );
      }),
      around(editorCommands.insertBreak, ({ next, state: cmdState }) => {
        if (state.reconcilingComposite) return next();
        const dryRun = isEditorDryRun(state.compositeEditor);

        if (rejectAroundUnavailable(dryRun)) return false;

        const sel = cmdState.selection();

        if (sel && RangeApi.isRange(sel)) {
          if (RangeApi.isExpanded(sel) && spansMultipleExcerpts(sel)) {
            if (!dryRun) {
              projector.notifyRefusal(
                projector.makeRefusal(
                  'cross-excerpt-boundary',
                  'Cannot split across excerpt boundaries.'
                )
              );
            }

            return false;
          }

          return withCommandOwner(cmdState, sel, next);
        }

        return next();
      }),
      around(editorCommands.insertSoftBreak, ({ next, state: cmdState }) => {
        if (state.reconcilingComposite) return next();
        const dryRun = isEditorDryRun(state.compositeEditor);

        if (rejectAroundUnavailable(dryRun)) return false;

        const sel = cmdState.selection.value();

        if (sel && SelectionApi.isMultiRange(sel)) {
          return runAroundReplaceRanges(
            cmdState,
            sel.ranges.map((range) => ({
              range,
              text: '\n',
            })),
            true
          );
        }

        if (sel && RangeApi.isRange(sel)) {
          if (RangeApi.isExpanded(sel) && spansMultipleExcerpts(sel)) {
            return runAroundReplaceRanges(
              cmdState,
              [{ range: sel, text: '\n' }],
              false
            );
          }

          return withCommandOwner(cmdState, sel, next);
        }

        return next();
      }),
      around(
        editorCommands.replaceSlice,
        ({ input, next, state: cmdState }) => {
          if (state.reconcilingComposite) return next();
          const dryRun = isEditorDryRun(state.compositeEditor);

          if (rejectAroundUnavailable(dryRun)) return false;

          const explicitAt = input.options?.at;
          const sel = cmdState.selection();
          const target =
            explicitAt && RangeApi.isRange(explicitAt)
              ? explicitAt
              : explicitAt === undefined && sel && RangeApi.isRange(sel)
                ? sel
                : null;

          if (
            target &&
            RangeApi.isExpanded(target) &&
            spansMultipleExcerpts(target)
          ) {
            if (!dryRun) {
              projector.notifyRefusal(
                projector.makeRefusal(
                  'cross-excerpt-boundary',
                  'Cannot replace a slice spanning multiple excerpts.'
                )
              );
            }

            return false;
          }

          return withCommandOwner(
            cmdState,
            explicitAt === undefined ? target : null,
            next
          );
        }
      ),
      around(editorCommands.insertNodes, ({ input, next, state: cmdState }) => {
        if (state.reconcilingComposite) return next();
        const dryRun = isEditorDryRun(state.compositeEditor);

        if (rejectAroundUnavailable(dryRun)) return false;

        if (input.options?.at !== undefined) return next();

        const sel = cmdState.selection();

        return withCommandOwner(
          cmdState,
          sel && RangeApi.isRange(sel) ? sel : null,
          next
        );
      }),
      around(editorCommands.removeNodes, ({ input, next, state: cmdState }) => {
        if (state.reconcilingComposite) return next();
        const dryRun = isEditorDryRun(state.compositeEditor);

        if (rejectAroundUnavailable(dryRun)) return false;

        if (input.options?.at !== undefined) return next();

        const sel = cmdState.selection();

        return withCommandOwner(
          cmdState,
          sel && RangeApi.isRange(sel) ? sel : null,
          next
        );
      }),
    ],
  });

  const bridgePlugins: PluginInput[] = [multiBufferPlugin];
  const { undoManager } = state;

  if (undoManager) {
    bridgePlugins.push(
      definePlugin('history', {
        api: () => ({
          canRedo: () => !state.disposed && undoManager.canRedo(),
          canUndo: () => !state.disposed && undoManager.canUndo(),
          redo: () => {
            if (state.disposed || !undoManager.canRedo()) {
              return Object.freeze({ status: 'empty' as const });
            }

            return Object.freeze({
              settled: undoManager.redo().then(mapWorkspaceUndoResult),
              status: 'pending' as const,
            });
          },
          undo: () => {
            if (state.disposed || !undoManager.canUndo()) {
              return Object.freeze({ status: 'empty' as const });
            }

            return Object.freeze({
              settled: undoManager.undo().then(mapWorkspaceUndoResult),
              status: 'pending' as const,
            });
          },
        }),
      })
    );
  }

  let compositeEditor: TCompositeEditor;

  try {
    compositeEditor = (
      options.createEditor
        ? options.createEditor({ plugins: Object.freeze(bridgePlugins) })
        : createEditor({ plugins: bridgePlugins })
    ) as TCompositeEditor;
  } catch (error) {
    if (
      undoManager &&
      error instanceof Error &&
      error.message.includes('plugin "history"')
    ) {
      throw new WorkspaceError(
        'invalid-shape',
        'MultiBuffer composite editor must not install HistoryPlugin; pass options.undoManager (WorkspaceUndoManager) instead.'
      );
    }
    throw error;
  }

  const destroyCompositeEditorSafe = (): void => {
    try {
      (compositeEditor as unknown as Editor).destroy();
    } catch {
      // Ignore composite editor teardown errors.
    }
  };

  if (!state.pluginInstalled) {
    destroyCompositeEditorSafe();
    throw new WorkspaceError(
      'invalid-shape',
      'CreateMultiBufferOptions.createEditor must include context.plugins in createEditor({ plugins: [...plugins, ...] }).'
    );
  }

  if (peekOwnerStore(compositeEditor)?.historyRuntime) {
    destroyCompositeEditorSafe();
    throw new WorkspaceError(
      'invalid-shape',
      'MultiBuffer composite editor must not install HistoryPlugin; pass options.undoManager (WorkspaceUndoManager) instead.'
    );
  }

  state.compositeEditor = compositeEditor;

  return {
    compositeEditor,
    destroyCompositeEditorSafe,
  };
};
