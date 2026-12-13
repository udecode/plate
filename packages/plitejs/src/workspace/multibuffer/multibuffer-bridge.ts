import { editorCommands } from '../../core/editor-commands';
import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import { registerEditorHistoryCoordinator } from '../../core/history-coordinator';
import { isEditorDryRun, peekOwnerStore } from '../../core/owner-store';
import { definePlugin } from '../../core/plugin-definition';
import { isProposeOnlyView } from '../../core/view-scope';
import { createEditor } from '../../create-editor';
import type { Editor, PluginInput } from '../../interfaces/editor';
import type { Descendant } from '../../interfaces/node';
import type { Point } from '../../interfaces/point';
import { type Range, RangeApi } from '../../interfaces/range';
import { SelectionApi } from '../../interfaces/selection';
import { WorkspaceError } from '../errors';
import {
  isWorkspaceUndoManagerBusy,
  registerWorkspaceUndoEditor,
  runWorkspaceUndoShortcut,
} from '../history/undo-manager';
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

  const compositeEditor = (
    options.createEditor
      ? options.createEditor({ plugins: Object.freeze(bridgePlugins) })
      : createEditor({ plugins: bridgePlugins })
  ) as TCompositeEditor;

  let unregisterUndoEditor: (() => void) | null = null;
  let unregisterHistoryCoordinator: (() => void) | null = null;

  const destroyCompositeEditorSafe = (): void => {
    unregisterHistoryCoordinator?.();
    unregisterHistoryCoordinator = null;
    unregisterUndoEditor?.();
    unregisterUndoEditor = null;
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

  if (undoManager) {
    const isMultiBufferReadOnly = (): boolean =>
      state.disposed ||
      state.bufferReadOnly ||
      compositeEditor.read.view.isReadOnly() ||
      isProposeOnlyView(compositeEditor);

    unregisterUndoEditor = registerWorkspaceUndoEditor(
      undoManager,
      compositeEditor
    );
    unregisterHistoryCoordinator = registerEditorHistoryCoordinator(
      compositeEditor,
      {
        canRun: (direction, replayOptions) => {
          if (
            isMultiBufferReadOnly() ||
            isWorkspaceUndoManagerBusy(undoManager)
          ) {
            return false;
          }

          const ready =
            direction === 'undo'
              ? undoManager.canUndo(replayOptions)
              : undoManager.canRedo(replayOptions);

          return ready ? 'action' : false;
        },
        dispatchControl: (direction, ctx) => {
          if (isMultiBufferReadOnly()) return false;

          return runWorkspaceUndoShortcut(undoManager, direction, {
            ...(ctx.replayOptions !== undefined
              ? { filter: ctx.replayOptions }
              : {}),
            ...(ctx.repeat ? { repeat: true } : {}),
          });
        },
        dispatchFromEditable: (direction, ctx) => {
          if (isMultiBufferReadOnly()) return false;

          runWorkspaceUndoShortcut(undoManager, direction, {
            ...(ctx.editorId !== undefined ? { editorId: ctx.editorId } : {}),
            ...(ctx.repeat ? { repeat: true } : {}),
          });

          return true;
        },
        isBusy: () =>
          !state.disposed && isWorkspaceUndoManagerBusy(undoManager),
        subscribe: (listener) => undoManager.subscribe(listener),
      }
    );
  }

  state.compositeEditor = compositeEditor;

  return {
    compositeEditor,
    destroyCompositeEditorSafe,
  };
};
