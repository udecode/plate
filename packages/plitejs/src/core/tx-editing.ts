import { applyAddMark } from '../editor/add-mark';
import { applyDelete } from '../editor/delete-backward';
import { applyDeleteSlice } from '../editor/delete-slice';
import { exitBreak } from '../editor/exit-break';
import { applyInsertBreak } from '../editor/insert-break';
import { applyInsertSoftBreak } from '../editor/insert-soft-break';
import { applyInsertTextCommand } from '../editor/insert-text';
import { applyRemoveMark } from '../editor/remove-mark';
import { applyToggleMark } from '../editor/toggle-mark';
import type {
  EditorMarks,
  EditorStateMarksApi,
  EditorTransactionBreakApi,
  EditorTransactionMarksApi,
  EditorTransactionSelectionApi,
  EditorTransactionSliceApi,
  EditorTransactionTextApi,
  Value,
} from '../interfaces/editor';
import { PathApi } from '../interfaces/path';
import { RangeApi } from '../interfaces/range';
import { type EditorSelection, SelectionApi } from '../interfaces/selection';
import { collapse as collapseSelection } from '../transforms-selection/collapse';
import { deselect } from '../transforms-selection/deselect';
import { applyMove } from '../transforms-selection/move';
import { select } from '../transforms-selection/select';
import { setPoint } from '../transforms-selection/set-point';
import { deleteText } from '../transforms-text/delete-text';
import { copyExplicitReplacementMarks } from '../transforms-text/insert-text';
import {
  asSelectionMotion,
  getCurrentSelection,
  getCurrentSelectionRoot,
  getSelectionRoot,
  setCurrentMarks,
  setTypedMarks,
} from './draft-selection';
import { editorCommands } from './editor-commands';
import { hasReadOnlyAncestorOrOwner } from './non-writable';
import { getActiveUpdateRoot } from './owner-store';
import { MAIN_ROOT_KEY, toPublicRoot } from './public-root';
import { assertSelectionSupported } from './selection-protocol';
import { defineSemanticUpdateMethod } from './semantic-update-method';
import { createSliceFitTransactionSpec } from './slice-fit';
import {
  getActiveMutationRoot,
  getSelectionNodeTargetRoot,
  resolveNodeTargetLocation,
  runWithMutationRoot,
} from './state-target-routing';
import { applyTransactionSpec, placeSelection } from './transaction-spec';
import type { TxExecContext } from './tx-context';

export const createTxEditingApi = <V extends Value>(
  ctx: TxExecContext<V>
): Readonly<{
  break: EditorTransactionBreakApi;
  marks: EditorTransactionMarksApi<V>;
  selection: EditorTransactionSelectionApi<EditorSelection, V>;
  slice: EditorTransactionSliceApi<V>;
  text: EditorTransactionTextApi;
}> => {
  const {
    assertActive,
    lens,
    owner: editor,
    ownerState,
    runLocationMutation,
    runNodeTargetMutation,
    runRootScoped,
    runSelectionMutation,
    runSelectionWrite,
    runTargetMutation,
    state,
  } = ctx;

  if (lens) {
    return {
      break: lens.break,
      marks: Object.freeze(
        Object.assign(
          (() => state.marks()) satisfies EditorStateMarksApi<V>,
          lens.marks
        )
      ),
      selection: Object.freeze(
        Object.assign(() => state.selection(), state.selection, lens.selection)
      ),
      slice: Object.freeze({
        get: (options) => state.slice.get(options),
        ...lens.slice,
      }),
      text: Object.freeze({
        ...state.text,
        ...lens.text,
      }),
    };
  }

  const breakApi: EditorTransactionBreakApi = Object.freeze({
    exit: (options) =>
      runSelectionMutation(() => exitBreak(editor, options)) ?? false,
    insert: defineSemanticUpdateMethod<EditorTransactionBreakApi['insert']>(
      () => {
        runSelectionMutation(() => applyInsertBreak(editor));
      },
      (command) => {
        command(editorCommands.insertBreak);
      }
    ),
    insertSoft: defineSemanticUpdateMethod<
      EditorTransactionBreakApi['insertSoft']
    >(
      () => {
        runSelectionMutation(() => applyInsertSoftBreak(editor));
      },
      (command) => {
        command(editorCommands.insertSoftBreak);
      }
    ),
  });

  const marks = Object.freeze(
    Object.assign((() => state.marks()) satisfies EditorStateMarksApi<V>, {
      add: defineSemanticUpdateMethod<EditorTransactionMarksApi<V>['add']>(
        (key, value) => {
          runSelectionMutation(() => applyAddMark(editor, key, value));
        },
        (command, [key, value]) => {
          command(editorCommands.addMark, { key, value });
        }
      ),
      remove: defineSemanticUpdateMethod<
        EditorTransactionMarksApi<V>['remove']
      >(
        (key) => {
          runSelectionMutation(() => applyRemoveMark(editor, key));
        },
        (command, [key]) => {
          command(editorCommands.removeMark, { key });
        }
      ),
      set: (nextMarks: EditorMarks<V> | null) => {
        runSelectionMutation(() => {
          if (nextMarks !== null) {
            const currentSelection = getCurrentSelection(editor);

            if (
              currentSelection &&
              RangeApi.isRange(currentSelection) &&
              RangeApi.isCollapsed(currentSelection) &&
              hasReadOnlyAncestorOrOwner(
                editor,
                currentSelection.anchor.path,
                getSelectionRoot(editor, currentSelection)
              )
            ) {
              return;
            }
          }
          setCurrentMarks(editor, nextMarks);
          if (nextMarks === null) setTypedMarks(editor, null);
        });
      },
      toggle: defineSemanticUpdateMethod<
        EditorTransactionMarksApi<V>['toggle']
      >(
        (key, value) => {
          const nextValue = value === undefined ? true : value;

          runSelectionMutation(() => {
            applyToggleMark(editor, key, nextValue);
          });
        },
        (command, [key, value = true]) => {
          command(editorCommands.toggleMark, { key, value });
        }
      ),
    })
  );
  const slice: EditorTransactionSliceApi<V> = Object.freeze({
    delete: defineSemanticUpdateMethod<EditorTransactionSliceApi<V>['delete']>(
      (options) =>
        runNodeTargetMutation(options, (resolvedOptions) => {
          applyDeleteSlice(editor, resolvedOptions);
        }),
      (command, [options = {}]) => {
        command(editorCommands.deleteSlice, {
          at: options.at,
          direction: options.direction ?? 'forward',
        });
      }
    ),
    get: (options) => state.slice.get(options),
    replace: defineSemanticUpdateMethod<
      EditorTransactionSliceApi<V>['replace']
    >(
      (nextSlice, options) =>
        ctx.runImplicitSelectionMutation(options, () => {
          const spec = createSliceFitTransactionSpec(
            editor,
            nextSlice,
            options
          );

          if (!spec) return false;

          applyTransactionSpec(editor, spec);

          return true;
        }) ?? false,
      (command, [nextSlice, options]) =>
        command(editorCommands.replaceSlice, { options, slice: nextSlice })
    ),
  });
  const selection = Object.freeze(
    Object.assign(() => state.selection(), state.selection, {
      collapse: defineSemanticUpdateMethod<
        EditorTransactionSelectionApi['collapse']
      >(
        (options = {}) => {
          runSelectionWrite(() => collapseSelection(editor, options));
        },
        (command, [options]) => {
          command(editorCommands.collapse, { options });
        }
      ),
      move: defineSemanticUpdateMethod<EditorTransactionSelectionApi['move']>(
        (options = {}) => {
          runSelectionWrite(() =>
            asSelectionMotion(editor, () => applyMove(editor, options))
          );
        },
        (command, [options]) => {
          command(editorCommands.move, { options });
        }
      ),
      set: defineSemanticUpdateMethod<EditorTransactionSelectionApi['set']>(
        (target) => {
          if (target == null) {
            runSelectionWrite(() => {
              deselect(editor);
            });
            return;
          }

          if (SelectionApi.isSelection(target)) {
            runRootScoped(() => {
              placeSelection(editor, () => {
                runWithMutationRoot(
                  editor,
                  SelectionApi.root(target) ??
                    getActiveMutationRoot(editor) ??
                    getActiveUpdateRoot(editor) ??
                    MAIN_ROOT_KEY,
                  () => select(editor, target)
                );
              });
            });
            return;
          }

          if (
            typeof target === 'object' &&
            target !== null &&
            Object.hasOwn(target, 'kind')
          ) {
            assertSelectionSupported(editor, target);
          }

          runRootScoped(() => {
            placeSelection(editor, () => {
              runLocationMutation(target, () => select(editor, target));
            });
          });
        },
        (command, [target], primitive) => {
          if (target == null) {
            primitive(target);
            return;
          }

          command(editorCommands.select, { target });
        }
      ),
      setNodes: (
        ...[targets, options]: Parameters<
          EditorTransactionSelectionApi['setNodes']
        >
      ) => {
        assertActive();

        if (targets.length === 0) {
          runSelectionWrite(() => {
            deselect(editor);
          });
          return;
        }

        runRootScoped(() => {
          const fallbackRoot =
            getActiveMutationRoot(editor) ??
            (getCurrentSelection(editor)
              ? getCurrentSelectionRoot(editor)
              : undefined) ??
            MAIN_ROOT_KEY;
          const directionalTargets = options?.anchor
            ? [options.anchor, options.focus]
            : [];
          const targetRoots = [...targets, ...directionalTargets].map(
            (target) =>
              PathApi.isPath(target)
                ? fallbackRoot
                : getSelectionNodeTargetRoot(editor, target)
          );
          const root = targetRoots[0];

          if (!root || targetRoots.some((candidate) => candidate !== root)) {
            throw new Error(
              'Node selection targets must be live nodes in one editor root.'
            );
          }

          placeSelection(editor, () => {
            runWithMutationRoot(editor, root, () => {
              const resolveSelectedPath = (
                target: (typeof targets)[number]
              ) => {
                const location = resolveNodeTargetLocation(editor, target);

                if (!location || !PathApi.isPath(location)) {
                  throw new Error(
                    'Node selection targets must resolve to live node paths.'
                  );
                }
                if (!ownerState.nodes.get(location)) {
                  throw new Error(
                    `Cannot select a missing node at path ${JSON.stringify(
                      location
                    )}.`
                  );
                }

                return location;
              };
              const paths = targets.map(resolveSelectedPath);
              const firstPath = paths[0];

              if (!firstPath) return;
              const endpoints = options?.anchor
                ? {
                    anchorPath: resolveSelectedPath(options.anchor),
                    focusPath: resolveSelectedPath(options.focus),
                  }
                : null;

              if (
                endpoints &&
                !paths.some((path) =>
                  PathApi.equals(path, endpoints.anchorPath)
                )
              ) {
                throw new Error(
                  'Node selection anchor must be one of the selected targets.'
                );
              }
              if (
                endpoints &&
                !paths.some((path) => PathApi.equals(path, endpoints.focusPath))
              ) {
                throw new Error(
                  'Node selection focus must be one of the selected targets.'
                );
              }

              const publicRoot = toPublicRoot(root);
              const selectionOptions = {
                mode: options?.mode ?? 'block',
                ...(publicRoot ? { root: publicRoot } : {}),
              };
              select(
                editor,
                SelectionApi.nodes(
                  [firstPath, ...paths.slice(1)],
                  endpoints
                    ? { ...endpoints, ...selectionOptions }
                    : selectionOptions
                )
              );
            });
          });
        });
      },
      setPoint: (
        ...args: Parameters<EditorTransactionSelectionApi['setPoint']>
      ) => {
        runSelectionWrite(() => setPoint(editor, ...args));
      },
    }) satisfies EditorTransactionSelectionApi<EditorSelection, V>
  );
  const text = Object.freeze({
    ...state.text,
    delete: (options = {}) =>
      runTargetMutation(options, (resolvedOptions) => {
        deleteText(editor, resolvedOptions);
      }),
    deleteBackward: defineSemanticUpdateMethod<
      EditorTransactionTextApi['deleteBackward']
    >(
      (options = {}) => {
        runSelectionMutation(() =>
          applyDelete(editor, {
            direction: 'backward',
            unit: options.unit ?? 'character',
          })
        );
      },
      (command, [options = {}]) => {
        command(editorCommands.delete, {
          direction: 'backward',
          unit: options.unit ?? 'character',
        });
      }
    ),
    deleteForward: defineSemanticUpdateMethod<
      EditorTransactionTextApi['deleteForward']
    >(
      (options = {}) => {
        runSelectionMutation(() =>
          applyDelete(editor, {
            direction: 'forward',
            unit: options.unit ?? 'character',
          })
        );
      },
      (command, [options = {}]) => {
        command(editorCommands.delete, {
          direction: 'forward',
          unit: options.unit ?? 'character',
        });
      }
    ),
    insert: defineSemanticUpdateMethod<EditorTransactionTextApi['insert']>(
      (nextText, options = {}) =>
        runTargetMutation(options, (resolvedOptions) => {
          copyExplicitReplacementMarks(options, resolvedOptions);
          applyInsertTextCommand(editor, nextText, resolvedOptions);
        }),
      (command, [nextText, options]) => {
        command(editorCommands.insertText, { options, text: nextText });
      }
    ),
  });

  return {
    break: breakApi,
    marks,
    selection,
    slice,
    text,
  };
};
