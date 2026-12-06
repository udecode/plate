import { type FormEvent, type RefObject, useCallback } from 'react';

import { PathApi, type Range, RangeApi, SelectionApi } from '../..';
import { getEditorRuntimeOwner } from '../../core/editor-runtime';
import { isEditorLensView } from '../../core/lens-host';
import { toPublicRoot } from '../../core/public-root';
import { getMutationVersion } from '../../core/public-state';
import { getSelection } from '../../dom';
import { DOMRootRuntime, findEditorDOMRootRuntime } from '../../dom/internal';
import { projectEditorView } from '../../editor-runtime-view';
import type { RootKey } from '../../interfaces/editor';
import type {
  EditableDOMBeforeInputContext,
  EditableDOMBeforeInputHandler,
} from '../components/editable';
import { focusPliteEditable } from '../hooks/focus-plite-editable';
import {
  createReactRuntimeViewEditor,
  useOptionalPliteRuntimeContext,
} from '../hooks/use-plite-runtime';
import { ReactEditor, type ReactRuntimeEditor } from '../plugin/react-editor';
import {
  profilePliteReactDuration,
  recordPliteReactRender,
} from '../render-profiler';
import {
  captureAndroidCrossBlockDOMSnapshot,
  isAndroidCompositionInputType,
  isAndroidLeafEmptyingDelete,
  resolveAndroidBeforeInputTarget,
  restoreAndroidCrossBlockDOMSnapshot,
  settleAndroidCompositionBeforeInput,
} from './android-composition';
import { readHiddenEndTarget } from './dom-coverage-selection';
import {
  getInputEventData,
  getInputEventTargetRanges,
} from './dom-input-event';
import type { EditableDOMRuntime } from './editable-dom-runtime';
import {
  dropsNativeEdits,
  type EditableCommand,
  prepareEditableBeforeInputKernel,
} from './editing-kernel';
import {
  armModelOwnedTextInputGuard,
  isEditableModelSelectionPreferredForInput,
  isSelectionInEditorView,
  setEditableModelSelectionPreference,
  shouldForceModelOwnedTextInput,
} from './input-controller';
import {
  getDOMInputRepairTarget,
  useEditableReactBeforeInputHandler,
} from './input-router';
import {
  clearExpiredTextInputRepairEcho,
  type EditableInputController,
  getSelectionChangeOrigin,
  getSelectionSource,
  replayAsAndroidCommand,
  runTrackedEditableCompositionMutation,
  setEditableSelectionOrigin,
  shouldMergeEditableCompositionHistory,
} from './input-state';
import { openInputTarget, textSealedElsewhere } from './input-target';
import {
  findNestedEditable,
  findSelectionNestedEditable,
  resolveEditableEventTarget,
} from './interaction-owner';
import {
  applyModelOwnedBeforeInputMutation,
  applyModelOwnedNativeHistoryEvent,
  type DeferredMutation,
} from './model-input-strategy';
import {
  applyEditableCommand,
  getUserTextLanding,
} from './mutation-controller';
import { getNativeBeforeInputDecision } from './native-input-strategy';
import {
  editorCommands,
  probeCommandNativeEquivalent,
  toInternalRoot,
} from './runtime-editor-api';
import type { EditableEventRuntime } from './runtime-event-engine';
import {
  readRuntimeSelection,
  readRuntimeSelectionRange,
} from './runtime-selection-state';
import {
  handleWebKitShadowDOMBeforeInput,
  restoreUserSelectionAfterBeforeInput,
  syncSelectionForBeforeInput,
} from './selection-reconciler';

type ReactBeforeInputHandler = (
  event: FormEvent<HTMLDivElement>
) => boolean | void;

const now = () => globalThis.performance?.now?.() ?? Date.now();

const isDOMBeforeInputHandled = (
  event: InputEvent,
  handler: EditableDOMBeforeInputHandler | undefined,
  context: EditableDOMBeforeInputContext
) => {
  if (!handler) {
    return false;
  }

  const shouldTreatEventAsHandled = handler(event, context);

  if (shouldTreatEventAsHandled != null) {
    if (shouldTreatEventAsHandled) {
      // native-override: app onDOMBeforeInput claimed the event, so cancel browser DOM mutation
      event.preventDefault();
    }

    return shouldTreatEventAsHandled;
  }

  return event.defaultPrevented;
};

const getSelectionRoot = (selection: Range | null) => selection?.anchor.root;

const getRootInputEditor = (
  editor: ReactRuntimeEditor,
  root: RootKey,
  runtimeContext: ReturnType<typeof useOptionalPliteRuntimeContext>
) =>
  (!isEditorLensView(editor)
    ? runtimeContext?.getMountedContentViewEditor(root)
    : undefined) ??
  createReactRuntimeViewEditor(
    projectEditorView(editor, { root: toPublicRoot(root) })
  );

export const probeBeforeInputInsertTextCommand = ({
  editor,
  selection,
  text,
}: {
  editor: ReactRuntimeEditor;
  selection: Range | null;
  text: string;
}) =>
  probeCommandNativeEquivalent(editor, editorCommands.insertText, {
    ...(selection &&
    getUserTextLanding(editor, {
      inputType: 'insertText',
      replayed: false,
      target: selection,
    }) === 'pinned'
      ? { options: { at: selection } }
      : {}),
    text,
  });

type CompositionFinalInputType = 'insertFromComposition' | 'insertText';

const isCompositionFinalInputType = (
  inputType: string
): inputType is CompositionFinalInputType =>
  inputType === 'insertFromComposition' || inputType === 'insertText';

export type CapturedCompositionModelInput = Readonly<{
  command: Readonly<Extract<EditableCommand, { kind: 'insert-text' }>> | null;
  data: string;
  inputType: CompositionFinalInputType;
}>;

export const captureCompositionModelInput = ({
  command,
  data,
  inputType,
}: {
  command: EditableCommand | null;
  data: string;
  inputType: CapturedCompositionModelInput['inputType'];
}): CapturedCompositionModelInput =>
  Object.freeze({
    command:
      command?.kind === 'insert-text' ? Object.freeze({ ...command }) : null,
    data,
    inputType,
  });

export const getPendingCompositionInputOwnership = ({
  editor,
  inputController,
  inputType,
  native,
}: {
  editor: ReactRuntimeEditor;
  inputController: EditableInputController;
  inputType: string;
  native: boolean;
}): 'external' | 'none' | 'editor' | 'settled' => {
  const pending = inputController.state.pendingCompositionEnd;

  if (!pending || !isCompositionFinalInputType(inputType)) {
    return 'none';
  }

  if (pending.ownership === 'settled') return 'settled';
  if (pending.ownership === 'external') return 'external';
  if (native || findEditorDOMRootRuntime(editor)?.isWebKitHost) return 'none';
  if (!ReactEditor.isComposing(editor)) return 'none';

  return 'editor';
};

export const claimSettledCompositionInput = ({
  data,
  inputController,
  inputType,
}: {
  data: unknown;
  inputController: EditableInputController;
  inputType: string;
}) => {
  const pending = inputController.state.pendingCompositionEnd;

  if (pending?.ownership !== 'settled') return false;

  const matches =
    typeof data === 'string' &&
    isCompositionFinalInputType(inputType) &&
    pending.data === data &&
    pending.inputTypes.includes(inputType);

  pending.cancel();
  return matches;
};

export const queuePendingCompositionModelInput = ({
  command,
  data,
  editor,
  inputController,
  inputType,
  onCommitted,
  repair,
  selection,
  setComposing,
}: {
  command: EditableCommand | null;
  data: string;
  editor: ReactRuntimeEditor;
  inputController: EditableInputController;
  inputType: CompositionFinalInputType;
  onCommitted?: () => void;
  repair: Pick<EditableEventRuntime['repair'], 'requestEditableRepair'>;
  selection: Range | null;
  setComposing: EditableEventRuntime['composition']['setComposing'];
}) => {
  const { pendingCompositionEnd } = inputController.state;

  if (pendingCompositionEnd?.ownership !== 'editor') return false;

  const capturedInput = captureCompositionModelInput({
    command,
    data,
    inputType,
  });
  const mergeHistory = shouldMergeEditableCompositionHistory(inputController);
  const historyCompositionId =
    inputController.domInputRuntime.compositionEpoch?.historyCompositionId;
  const selectionAnchor = selection
    ? editor.anchor(selection, {
        association: 'inward',
        deletion: 'nearest',
      })
    : null;
  let selectionReleased = false;
  let request: ReturnType<typeof applyModelOwnedBeforeInputMutation> = null;

  const releaseSelection = () => {
    if (selectionReleased) return null;

    selectionReleased = true;
    return selectionAnchor?.release() ?? null;
  };

  return pendingCompositionEnd.replaceWithInput(
    Object.freeze({
      commit: (fallbackSelection, { publish }) => {
        if (inputController.state.compositionSession?.modelCommitted) {
          return false;
        }

        const liveSelection = releaseSelection() ?? fallbackSelection;

        if (!liveSelection) return false;

        const { committed } = runTrackedEditableCompositionMutation({
          callback: () => {
            request = applyModelOwnedBeforeInputMutation({
              command: capturedInput.command,
              commitsComposition: true,
              data: capturedInput.data,
              editor,
              historyCompositionId,
              inputController,
              inputType: capturedInput.inputType,
              mergeHistory,
              native: false,
              preserveComposing: true,
              selection: liveSelection,
              setComposing,
            });
          },
          editor,
          inputController,
        });
        if (publish && committed) {
          setEditableModelSelectionPreference({
            inputController,
            preferModelSelection: true,
            reason: 'composition',
            selectionSource: 'model-owned',
          });
          armModelOwnedTextInputGuard({ inputController });
          setEditableSelectionOrigin(
            inputController.state,
            'programmatic-export'
          );
        }
        return committed;
      },
      complete: () => {
        repair.requestEditableRepair(
          request && request.kind !== 'none'
            ? request
            : {
                focus: true,
                forceRender: true,
                kind: 'repair-caret',
                selectionSourceTransition: {
                  preferModelSelection: true,
                  reason: 'model-command',
                  selectionSource: 'model-owned',
                },
              }
        );
        onCommitted?.();

        if (!capturedInput.command) {
          restoreUserSelectionAfterBeforeInput({ editor });
        }
      },
      data: capturedInput.data,
      discard: () => {
        releaseSelection();
      },
      inputType: capturedInput.inputType,
    })
  );
};

export const getDeferredNativeTextInputRepairPathKey = ({
  data,
  deferNativeTextInputRepair,
  inputType,
  native,
  selection,
}: {
  data: unknown;
  deferNativeTextInputRepair: boolean;
  inputType: string;
  native: boolean;
  selection: Range | null;
}) => {
  if (
    !deferNativeTextInputRepair ||
    !native ||
    inputType !== 'insertText' ||
    typeof data !== 'string' ||
    data.length === 0 ||
    !selection ||
    !RangeApi.isCollapsed(selection)
  ) {
    return null;
  }

  return selection.anchor.path.join(',');
};

export const shouldFlushPendingNativeTextInputBeforeDOMBeforeInput = ({
  pendingNativeTextInputRepairPathKey,
}: {
  inputType: string;
  pendingNativeTextInputRepairPathKey: string | null | undefined;
}) => !!pendingNativeTextInputRepairPathKey;

export const shouldFlushSelectionChangeBeforeDOMBeforeInput = ({
  inputController,
  inputType,
}: {
  inputController: EditableInputController;
  inputType: string;
}) =>
  !isEditableModelSelectionPreferredForInput({
    inputController,
    inputType,
  });

export const shouldIgnoreDOMBeforeInputWithoutSelection = ({
  event,
  nativeRangeCount,
}: {
  event: InputEvent;
  nativeRangeCount: number | null;
}) =>
  nativeRangeCount === 0 &&
  (event.inputType.startsWith('delete') ||
    event.inputType.startsWith('insert')) &&
  getInputEventTargetRanges(event).length === 0;

export const shouldAllowBeforeInputSelectionImport = ({
  event,
  selectionPolicyAllowsDOMImport,
}: {
  event: InputEvent;
  selectionPolicyAllowsDOMImport: boolean;
}) =>
  selectionPolicyAllowsDOMImport || getInputEventTargetRanges(event).length > 0;

export const useRuntimeBeforeInputEvents = ({
  androidInputManagerRef,
  deferNativeTextInputRepair = false,
  deferredMutations,
  editor,
  handledDOMBeforeInputRef,
  inputController,
  flushPendingNativeTextInput,
  onBeforeInput,
  onDOMBeforeInput,
  onInput,
  onUserInput,
  webKitProbeActive,
  queuePendingNativeTextInput,
  readOnly,
  repair,
  runtime,
  selection,
  setComposing,
  trace,
}: {
  androidInputManagerRef: EditableEventRuntime['android']['managerRef'];
  deferNativeTextInputRepair?: boolean;
  deferredMutations: RefObject<DeferredMutation[]>;
  editor: ReactRuntimeEditor;
  handledDOMBeforeInputRef: RefObject<boolean>;
  inputController: EditableInputController;
  flushPendingNativeTextInput?: () => void;
  onBeforeInput?: ReactBeforeInputHandler;
  onDOMBeforeInput?: EditableDOMBeforeInputHandler;
  onInput?: unknown;
  onUserInput: () => void;
  webKitProbeActive: RefObject<boolean>;
  queuePendingNativeTextInput?: (input: {
    data: string;
    inputType: string;
    rootElement: HTMLElement;
    selection: Range | null;
  }) => boolean;
  readOnly: boolean;
  repair: EditableEventRuntime['repair'];
  runtime: EditableDOMRuntime;
  selection: EditableEventRuntime['selection'];
  setComposing: EditableEventRuntime['composition']['setComposing'];
  trace: EditableEventRuntime['trace'];
}) => {
  const pliteRuntimeContext = useOptionalPliteRuntimeContext();
  const handleDOMBeforeInput = useCallback(
    (event: InputEvent) => {
      profilePliteReactDuration('beforeinput-total', () => {
        const { root: eventRoot, target: eventTarget } =
          resolveEditableEventTarget(event, runtime.rootRef.current);

        const shouldFlushPendingTextInput =
          deferNativeTextInputRepair &&
          shouldFlushPendingNativeTextInputBeforeDOMBeforeInput({
            inputType: event.inputType,
            pendingNativeTextInputRepairPathKey:
              inputController.state.pendingNativeTextInputRepairPathKey,
          });

        if (shouldFlushPendingTextInput) {
          flushPendingNativeTextInput?.();
        }

        const decision = profilePliteReactDuration('beforeinput-prepare', () =>
          prepareEditableBeforeInputKernel({
            editor,
            event,
            inputController,
            root: eventRoot,
          })
        );
        inputController.state.activeIntent = decision.intent;
        profilePliteReactDuration('beforeinput-trace', () =>
          trace.recordKernelEventTrace({
            command: decision.command,
            family: 'beforeinput',
            intent: decision.intent,
            ownership: decision.ownership,
            target: eventTarget,
          })
        );
        const el = profilePliteReactDuration('beforeinput-root-node', () =>
          ReactEditor.editable(editor)
        );
        if (
          !el ||
          profilePliteReactDuration('beforeinput-nested-editable-target', () =>
            findNestedEditable(el, eventTarget)
          )
        ) {
          return;
        }

        if (
          decision.intent === 'history' &&
          profilePliteReactDuration('beforeinput-native-history', () =>
            applyModelOwnedNativeHistoryEvent({
              editor,
              event,
              readOnly,
              runtime,
            })
          )
        ) {
          // native-override: model owns historyUndo and historyRedo beforeinput instead of browser undo stack
          event.preventDefault();
          event.stopImmediatePropagation();
          handledDOMBeforeInputRef.current = true;
          return;
        }

        if (
          profilePliteReactDuration(
            'beforeinput-complete-duplicate-command',
            () =>
              DOMRootRuntime.resolveInputRuntime(
                editor
              ).completeDuplicateCommandEditingEpoch(decision.command)
          )
        ) {
          // native-override: suppress duplicate beforeinput for a command already executed on keydown
          event.preventDefault();
          event.stopImmediatePropagation();
          handledDOMBeforeInputRef.current = true;
          return;
        }

        if (decision.internalTarget) {
          event.stopImmediatePropagation();
          return;
        }

        const compositionTarget =
          runtime.isAndroidHost && !dropsNativeEdits(editor, readOnly)
            ? settleAndroidCompositionBeforeInput({
                editor,
                event,
                inputController,
                setComposing,
              })
            : null;

        if (
          dropsNativeEdits(editor, readOnly) &&
          ReactEditor.hasEditableTarget(editor, eventTarget)
        ) {
          // native-override: block native beforeinput DOM mutations on read-only or authored-preview views
          event.preventDefault();
          event.stopImmediatePropagation();
          handledDOMBeforeInputRef.current = true;
          return;
        }

        const root = profilePliteReactDuration(
          'beforeinput-root-owner',
          () => el.getRootNode() as Document | ShadowRoot
        );
        const modelSelection = readRuntimeSelection(editor);
        const modelSelectionCommand = decision.command;

        if (
          !readOnly &&
          ReactEditor.hasEditableTarget(editor, eventTarget) &&
          SelectionApi.isNode(modelSelection)
        ) {
          profilePliteReactDuration('beforeinput-on-user-input', onUserInput);

          if (
            claimSettledCompositionInput({
              data: event.data,
              inputController,
              inputType: event.inputType,
            })
          ) {
            // native-override: drop late final composition beforeinput already committed by compositionend fallback
            event.preventDefault();
            event.stopImmediatePropagation();
            handledDOMBeforeInputRef.current = true;
            return;
          }

          // With no DOM selection, the browser places its own caret before it
          // asks, so the DOM follows the model again.
          if (
            event.inputType.startsWith('insert') &&
            openInputTarget(editor) === 'sealed'
          ) {
            // native-override: block browser insertion into a sealed NodeSelection target before resyncing selection
            event.preventDefault();
            event.stopImmediatePropagation();
            handledDOMBeforeInputRef.current = true;
            repair.requestEditableRepair({
              kind: 'sync-selection',
              selectionSourceTransition: {
                preferModelSelection: true,
                reason: 'model-command',
                selectionSource: 'model-owned',
              },
            });
            return;
          }

          if (modelSelectionCommand?.kind === 'insert-text') {
            // native-override: NodeSelection has no native DOM text range, so model owns insert-text replacement
            event.preventDefault();
            event.stopImmediatePropagation();
            handledDOMBeforeInputRef.current = true;
            const applyMutation = () =>
              applyModelOwnedBeforeInputMutation({
                command: modelSelectionCommand,
                data: event.data ?? modelSelectionCommand.text,
                editor,
                inputController,
                inputType: event.inputType,
                mergeHistory:
                  isCompositionFinalInputType(event.inputType) &&
                  shouldMergeEditableCompositionHistory(inputController),
                native: false,
                selection: modelSelection,
                setComposing,
              });
            const request = isCompositionFinalInputType(event.inputType)
              ? runTrackedEditableCompositionMutation({
                  callback: applyMutation,
                  editor,
                  inputController,
                }).result
              : applyMutation();

            setEditableModelSelectionPreference({
              inputController,
              preferModelSelection: true,
              reason: 'model-command',
              selectionSource: 'model-owned',
            });
            armModelOwnedTextInputGuard({ inputController });
            if (request) repair.requestEditableRepair(request);
            return;
          }

          if (event.inputType.startsWith('insert')) {
            // native-override: block remaining raw browser insertions while NodeSelection owns non-text selection
            event.preventDefault();
            event.stopImmediatePropagation();
            handledDOMBeforeInputRef.current = true;
            return;
          }
        }

        if (
          profilePliteReactDuration('beforeinput-webkit-shadow', () =>
            handleWebKitShadowDOMBeforeInput({
              editor,
              event,
              webKitProbeActive,
              root,
              window,
            })
          )
        ) {
          return;
        }
        profilePliteReactDuration('beforeinput-on-user-input', onUserInput);

        const editableTarget = profilePliteReactDuration(
          'beforeinput-has-editable-target',
          () => ReactEditor.hasEditableTarget(editor, eventTarget)
        );

        if (!readOnly && editableTarget) {
          if (
            profilePliteReactDuration('beforeinput-without-selection', () =>
              shouldIgnoreDOMBeforeInputWithoutSelection({
                event,
                nativeRangeCount: getSelection(root)?.rangeCount ?? null,
              })
            )
          ) {
            return;
          }

          handledDOMBeforeInputRef.current = true;
          const shouldFlushSelectionChange = profilePliteReactDuration(
            'beforeinput-should-flush-selection',
            () =>
              shouldFlushSelectionChangeBeforeDOMBeforeInput({
                inputController,
                inputType: event.inputType,
              })
          );

          if (shouldFlushSelectionChange) {
            profilePliteReactDuration('beforeinput-flush-selection', () =>
              selection.flushSelectionChange()
            );
          }
          selection.settleHiddenEnd(el);

          if (textSealedElsewhere(editor)) {
            // native-override: block native beforeinput when the target text belongs to a sealed region
            event.preventDefault();
            event.stopImmediatePropagation();
            return;
          }

          let currentSelection = profilePliteReactDuration(
            'beforeinput-read-selection',
            () => readRuntimeSelectionRange(editor)
          );

          if (
            !profilePliteReactDuration('beforeinput-is-editor-view', () =>
              isSelectionInEditorView(editor, currentSelection)
            )
          ) {
            return;
          }

          const hasAppDOMInputPolicy = Boolean(
            onDOMBeforeInput || onBeforeInput || onInput
          );

          if (hasAppDOMInputPolicy) {
            flushPendingNativeTextInput?.();
            currentSelection = profilePliteReactDuration(
              'beforeinput-reread-selection-after-native-text-flush',
              () => readRuntimeSelectionRange(editor)
            );
          }

          let lastInsertTextProbe: Readonly<{
            probe: ReturnType<typeof probeBeforeInputInsertTextCommand>;
            selection: Range | null;
            text: string;
            version: number;
          }> | null = null;
          const probeInsertText = (range: Range | null, text: string) => {
            const version = getMutationVersion(getEditorRuntimeOwner(editor));

            if (
              lastInsertTextProbe?.version === version &&
              lastInsertTextProbe.text === text &&
              RangeApi.equals(lastInsertTextProbe.selection, range)
            ) {
              return lastInsertTextProbe.probe;
            }

            const probe = probeBeforeInputInsertTextCommand({
              editor,
              selection: range,
              text,
            });

            lastInsertTextProbe = { probe, selection: range, text, version };

            return probe;
          };
          const skipNativeBeforeInputDecision =
            androidInputManagerRef.current !== null && !onDOMBeforeInput;
          const beforeInputDecision = skipNativeBeforeInputDecision
            ? null
            : profilePliteReactDuration('beforeinput-native-decision', () =>
                getNativeBeforeInputDecision({
                  allowDirtyDOMText:
                    deferNativeTextInputRepair &&
                    getSelectionSource(inputController.state) === 'dom-current',
                  editor,
                  event,
                  hasAppDOMInputPolicy,
                  isCommandNativeEquivalent: () => {
                    const evaluation = probeInsertText(
                      currentSelection,
                      event.data ?? ''
                    );

                    if (!evaluation.nativeEquivalent) {
                      recordPliteReactRender({
                        id: `beforeinput-command-material:${
                          evaluation.materialHandlers.join(',') || 'non-default'
                        }`,
                        kind: 'runtime-time',
                      });
                    }

                    return evaluation.nativeEquivalent;
                  },
                  selection: currentSelection,
                })
              );
          const data = beforeInputDecision
            ? beforeInputDecision.data
            : getInputEventData(event);
          const type = beforeInputDecision
            ? beforeInputDecision.inputType
            : event.inputType;
          const isCompositionChange =
            beforeInputDecision?.isCompositionChange ?? false;
          const initialNative = beforeInputDecision?.native ?? false;
          const initialNativeBlocker =
            beforeInputDecision?.nativeBlocker ?? null;
          const shouldAbortForCompositionChange =
            beforeInputDecision?.shouldAbortForCompositionChange ?? false;
          if (!initialNative && initialNativeBlocker) {
            recordPliteReactRender({
              id: `beforeinput-native-blocked:${initialNativeBlocker}`,
              kind: 'runtime-time',
            });
          }
          clearExpiredTextInputRepairEcho(inputController, now());
          let selectionRoot = getSelectionRoot(currentSelection);
          if (!selectionRoot) {
            const nested = findSelectionNestedEditable(el);
            selectionRoot = nested?.kind === 'view' ? nested.root : undefined;
          }
          const viewRoot = profilePliteReactDuration(
            'beforeinput-read-view-root',
            () => toInternalRoot(editor.read((state) => state.view.root()))
          );
          const targetEditor =
            selectionRoot && selectionRoot !== viewRoot
              ? getRootInputEditor(editor, selectionRoot, pliteRuntimeContext)
              : null;

          if (
            claimSettledCompositionInput({
              data,
              inputController,
              inputType: type,
            })
          ) {
            // native-override: drop late final composition beforeinput already committed by compositionend fallback
            event.preventDefault();
            return;
          }

          if (targetEditor && targetEditor !== editor) {
            const pendingCompositionInputOwnership =
              getPendingCompositionInputOwnership({
                editor,
                inputController,
                inputType: type,
                native: false,
              });

            if (pendingCompositionInputOwnership === 'external') return;

            // native-override: selection lives in another mounted content root, so redirect beforeinput there
            event.preventDefault();
            event.stopImmediatePropagation();
            handledDOMBeforeInputRef.current = true;

            if (
              pendingCompositionInputOwnership === 'editor' &&
              typeof data === 'string' &&
              isCompositionFinalInputType(type) &&
              queuePendingCompositionModelInput({
                command: decision.command,
                data,
                editor: targetEditor,
                inputController,
                inputType: type,
                onCommitted: () => focusPliteEditable(targetEditor),
                repair,
                selection:
                  currentSelection ?? readRuntimeSelectionRange(targetEditor),
                setComposing,
              })
            ) {
              return;
            }

            const request = profilePliteReactDuration(
              'beforeinput-redirect-root',
              () => {
                const applyMutation = () =>
                  applyModelOwnedBeforeInputMutation({
                    command: decision.command,
                    data,
                    editor: targetEditor,
                    inputController,
                    inputType: type,
                    mergeHistory:
                      isCompositionFinalInputType(type) &&
                      shouldMergeEditableCompositionHistory(inputController),
                    native: false,
                    selection:
                      currentSelection ??
                      readRuntimeSelectionRange(targetEditor),
                    setComposing,
                  });

                return isCompositionFinalInputType(type)
                  ? runTrackedEditableCompositionMutation({
                      callback: applyMutation,
                      editor: targetEditor,
                      inputController,
                    }).result
                  : applyMutation();
              }
            );

            if (request) {
              focusPliteEditable(targetEditor);
            }

            return;
          }

          const domBeforeInputContext: EditableDOMBeforeInputContext = {
            data,
            editor,
            event,
            inputType: type,
            intent: decision.intent,
            native: initialNative,
            selection: currentSelection,
          };

          const runDOMBeforeInputHandler = () =>
            isDOMBeforeInputHandled(
              event,
              onDOMBeforeInput,
              domBeforeInputContext
            );
          const domBeforeInputHandled = profilePliteReactDuration(
            'beforeinput-dom-handler',
            () =>
              isCompositionFinalInputType(type)
                ? runTrackedEditableCompositionMutation({
                    callback: runDOMBeforeInputHandler,
                    editor,
                    inputController,
                  }).result
                : runDOMBeforeInputHandler()
          );

          if (domBeforeInputHandled) {
            return;
          }

          if (androidInputManagerRef.current) {
            if (isAndroidCompositionInputType(type)) {
              return;
            }

            const androidManager = androidInputManagerRef.current;

            restoreAndroidCrossBlockDOMSnapshot(editor, inputController, {
              rebuildSurvivingLines: true,
            });

            const isDeleteEdit =
              type.startsWith('delete') && type !== 'deleteByDrag';
            const androidTarget = compositionTarget
              ? null
              : resolveAndroidBeforeInputTarget({
                  editor,
                  editorElement: el,
                  event,
                  inputController,
                  root,
                });

            const effectiveTarget =
              compositionTarget ??
              androidTarget?.target ??
              readRuntimeSelectionRange(editor);
            const targetSpansLeaves =
              androidTarget?.spansLeaves ??
              Boolean(
                effectiveTarget &&
                !PathApi.equals(
                  effectiveTarget.anchor.path,
                  effectiveTarget.focus.path
                )
              );
            const emptiesStructuredLeaf =
              isDeleteEdit &&
              Boolean(
                effectiveTarget &&
                isAndroidLeafEmptyingDelete(editor, type, effectiveTarget)
              );
            const needsPendingFlushOnStructuralEdit =
              !ReactEditor.isComposing(editor) &&
              androidManager.hasPendingChanges() &&
              (isDeleteEdit ||
                type === 'insertReplacementText' ||
                type === 'insertParagraph' ||
                type === 'insertLineBreak');

            const isExpandedReplaceOrDelete =
              Boolean(
                effectiveTarget && RangeApi.isExpanded(effectiveTarget)
              ) &&
              (isDeleteEdit || type === 'insertReplacementText');

            const isCancelableStructuralEdit =
              event.cancelable &&
              Boolean(effectiveTarget) &&
              ((targetSpansLeaves &&
                (isDeleteEdit ||
                  type === 'insertParagraph' ||
                  type === 'insertLineBreak')) ||
                emptiesStructuredLeaf ||
                isExpandedReplaceOrDelete ||
                needsPendingFlushOnStructuralEdit);

            if (isCancelableStructuralEdit && effectiveTarget) {
              if (androidManager.hasPendingChanges()) {
                androidManager.flush();
              }

              const refreshedTarget =
                compositionTarget ??
                resolveAndroidBeforeInputTarget({
                  editor,
                  editorElement: el,
                  event,
                  inputController,
                  root,
                })?.target ??
                readRuntimeSelectionRange(editor) ??
                effectiveTarget;

              // native-override: cancel cross-leaf, leaf-emptying, or pending-flush Android structural edits so Chrome does not remove React-owned elements or diverge from the model
              event.preventDefault();
              handledDOMBeforeInputRef.current = true;
              runtime.cancelSelectionChangeHandlers();

              let request: ReturnType<
                typeof applyModelOwnedBeforeInputMutation
              > = null;

              replayAsAndroidCommand(inputController, () => {
                const currentModelSelection = readRuntimeSelectionRange(editor);

                if (
                  !currentModelSelection ||
                  !RangeApi.equals(currentModelSelection, refreshedTarget)
                ) {
                  applyEditableCommand({
                    command: { kind: 'select', selection: refreshedTarget },
                    editor,
                  });
                }

                request = applyModelOwnedBeforeInputMutation({
                  command: decision.command,
                  data,
                  editor,
                  inputController,
                  inputType: type,
                  native: false,
                  selection: refreshedTarget,
                  setComposing,
                });
              });

              setEditableModelSelectionPreference({
                inputController,
                preferModelSelection: true,
                reason: 'model-command',
                selectionSource: 'model-owned',
              });
              armModelOwnedTextInputGuard({ inputController });
              if (request) {
                repair.requestEditableRepair(request);
              }
              return;
            }

            if (
              !event.cancelable &&
              effectiveTarget &&
              (androidTarget?.spansBlocks ||
                targetSpansLeaves ||
                emptiesStructuredLeaf)
            ) {
              captureAndroidCrossBlockDOMSnapshot(
                editor,
                inputController,
                effectiveTarget,
                { allowSingleBlock: true }
              );
            }

            androidManager.handleDOMBeforeInput(
              event,
              compositionTarget ?? androidTarget?.target ?? null
            );
            return;
          }

          if (shouldAbortForCompositionChange) {
            return;
          }

          profilePliteReactDuration('beforeinput-run-deferred-intents', () =>
            runTrackedEditableCompositionMutation({
              callback: () => {
                for (const intent of deferredMutations.current) {
                  intent();
                }
                deferredMutations.current = [];
              },
              editor,
              inputController,
            })
          );

          let native = initialNative;
          const forceModelOwnedTextInput = profilePliteReactDuration(
            'beforeinput-force-model-owned-text-input',
            () =>
              shouldForceModelOwnedTextInput({
                inputController,
                inputType: type,
              })
          );

          const beforeInputSelection = profilePliteReactDuration(
            'beforeinput-sync-selection',
            () => {
              const selectionPolicyAllowsDOMImport =
                selection.allowDOMSelectionImport(decision.selectionPolicy);
              // A parked DOM range is Plite's own write, so its target ranges
              // name only the shown part of the model range.
              const actsOnModelRange =
                RangeApi.isRange(currentSelection) &&
                readHiddenEndTarget(
                  editor,
                  currentSelection,
                  el,
                  inputController
                ) === 'model';

              return syncSelectionForBeforeInput({
                allowDOMSelectionImport:
                  !actsOnModelRange &&
                  shouldAllowBeforeInputSelectionImport({
                    event,
                    selectionPolicyAllowsDOMImport,
                  }),
                data,
                editor,
                editorElement: el,
                event,
                forceModelOwnedTextInput,
                inputController,
                inputType: type,
                isCompositionChange,
                native,
                pendingNativeTextInputRepairPathKey:
                  inputController.state.pendingNativeTextInputRepairPathKey,
                pendingNativeTextInputRepairOffset:
                  inputController.state.pendingNativeTextInputRepairOffset,
                preferModelSelectionForInput:
                  isEditableModelSelectionPreferredForInput({
                    inputController,
                    inputType: type,
                  }) || forceModelOwnedTextInput,
                root,
                selectionChangeOrigin: getSelectionChangeOrigin(
                  inputController.state
                ),
                selection: currentSelection,
                textInputOwnership: inputController.state.textInputOwnership,
              });
            }
          );
          ({ native } = beforeInputSelection);
          if (initialNative && !native && beforeInputSelection.nativeBlocker) {
            recordPliteReactRender({
              id: `beforeinput-native-demoted:${beforeInputSelection.nativeBlocker}`,
              kind: 'runtime-time',
            });
          }
          currentSelection = beforeInputSelection.selection;
          inputController.state.textInputOwnership =
            type === 'insertText' ? (native ? 'native' : 'model') : null;
          const pendingCompositionInputOwnership =
            getPendingCompositionInputOwnership({
              editor,
              inputController,
              inputType: type,
              native,
            });

          if (pendingCompositionInputOwnership === 'external') {
            return;
          }

          if (native && type === 'insertText' && !isCompositionChange) {
            setEditableModelSelectionPreference({
              inputController,
              preferModelSelection: false,
              reason: 'native-selection',
              selectionSource: 'dom-current',
            });
          }

          let didRepairNonNativeDOMTextInput = false;

          if (
            pendingCompositionInputOwnership !== 'editor' &&
            deferNativeTextInputRepair &&
            !native &&
            type === 'insertText' &&
            typeof data === 'string' &&
            data.length > 0 &&
            currentSelection &&
            RangeApi.isCollapsed(currentSelection)
          ) {
            flushPendingNativeTextInput?.();
            currentSelection = profilePliteReactDuration(
              'beforeinput-reread-selection-for-dom-repair',
              () => readRuntimeSelectionRange(editor)
            );

            if (currentSelection && RangeApi.isCollapsed(currentSelection)) {
              const commandProbe = profilePliteReactDuration(
                'beforeinput-dom-repair-command-probe',
                () => probeInsertText(currentSelection, data)
              );

              if (commandProbe.nativeEquivalent) {
                const pendingTarget = profilePliteReactDuration(
                  'beforeinput-dom-repair-target',
                  () =>
                    getDOMInputRepairTarget(
                      editor,
                      el,
                      {
                        data,
                        inputType: type,
                      },
                      {
                        preferRuntimeSelection: true,
                      }
                    )
                );

                if (
                  pendingTarget?.insert &&
                  PathApi.equals(
                    pendingTarget.path,
                    currentSelection.anchor.path
                  )
                ) {
                  profilePliteReactDuration(
                    'beforeinput-repair-dom-input',
                    () =>
                      runTrackedEditableCompositionMutation({
                        callback: () =>
                          trace.repairDOMInputWithTrace(
                            {
                              data,
                              inputType: type,
                              target: pendingTarget,
                            },
                            el
                          ),
                        editor,
                        inputController,
                      })
                  );
                  setEditableModelSelectionPreference({
                    inputController,
                    preferModelSelection: true,
                    reason: 'model-command',
                    selectionSource: 'model-owned',
                  });
                  armModelOwnedTextInputGuard({ inputController });
                  didRepairNonNativeDOMTextInput = true;
                  currentSelection = profilePliteReactDuration(
                    'beforeinput-reread-selection-after-dom-repair',
                    () => readRuntimeSelectionRange(editor)
                  );
                }
              }
            }
          }

          profilePliteReactDuration(
            'beforeinput-set-pending-repair-path',
            () => {
              inputController.state.pendingNativeTextInputRepairPathKey =
                getDeferredNativeTextInputRepairPathKey({
                  data,
                  deferNativeTextInputRepair,
                  inputType: type,
                  native,
                  selection: currentSelection,
                });
              inputController.state.pendingNativeTextInputRepairOffset = null;
            }
          );

          if (isCompositionChange) {
            return;
          }

          if (
            pendingCompositionInputOwnership === 'editor' &&
            typeof data === 'string' &&
            isCompositionFinalInputType(type)
          ) {
            // native-override: queue final composition input on the pending compositionend controller to commit once
            event.preventDefault();

            if (
              queuePendingCompositionModelInput({
                command: decision.command,
                data,
                editor,
                inputController,
                inputType: type,
                repair,
                selection: currentSelection,
                setComposing,
              })
            ) {
              inputController.state.pendingNativeTextInputRepairPathKey = null;
              inputController.state.pendingNativeTextInputRepairOffset = null;
              return;
            }
          }

          if (!native) {
            profilePliteReactDuration('beforeinput-prevent-default', () => {
              // native-override: model owns non-native beforeinput edits and blocks unmanaged browser DOM mutations
              event.preventDefault();
            });
          }

          const queuedPendingNativeTextRepair =
            deferNativeTextInputRepair &&
            native &&
            type === 'insertText' &&
            typeof data === 'string' &&
            data.length > 0
              ? profilePliteReactDuration(
                  'beforeinput-queue-native-text-repair',
                  () =>
                    queuePendingNativeTextInput?.({
                      data,
                      inputType: type,
                      rootElement: el,
                      selection: currentSelection,
                    }) ?? false
                )
              : false;

          const request = didRepairNonNativeDOMTextInput
            ? null
            : profilePliteReactDuration('beforeinput-apply-model', () => {
                const applyMutation = () =>
                  applyModelOwnedBeforeInputMutation({
                    command: decision.command,
                    data,
                    editor,
                    inputController,
                    inputType: type,
                    mergeHistory:
                      isCompositionFinalInputType(type) &&
                      shouldMergeEditableCompositionHistory(inputController),
                    native,
                    selection: currentSelection,
                    setComposing,
                  });

                return isCompositionFinalInputType(type)
                  ? runTrackedEditableCompositionMutation({
                      callback: applyMutation,
                      editor,
                      inputController,
                    }).result
                  : applyMutation();
              });
          if (request) {
            const shouldDeferNativeTextRepair =
              deferNativeTextInputRepair &&
              native &&
              type === 'insertText' &&
              typeof data === 'string' &&
              data.length > 0 &&
              queuedPendingNativeTextRepair &&
              request.kind === 'repair-caret-after-text-insert';

            if (!shouldDeferNativeTextRepair) {
              profilePliteReactDuration('beforeinput-request-repair', () =>
                repair.requestEditableRepair(request)
              );
            }
          }

          if (!decision.command) {
            profilePliteReactDuration(
              'beforeinput-restore-user-selection',
              () => restoreUserSelectionAfterBeforeInput({ editor })
            );
          }
        }
      });
    },
    [
      androidInputManagerRef,
      deferNativeTextInputRepair,
      deferredMutations,
      editor,
      flushPendingNativeTextInput,
      handledDOMBeforeInputRef,
      inputController,
      onBeforeInput,
      onDOMBeforeInput,
      onInput,
      onUserInput,
      webKitProbeActive,
      queuePendingNativeTextInput,
      readOnly,
      repair,
      runtime,
      selection,
      setComposing,
      pliteRuntimeContext,
      trace,
    ]
  );
  const handleViewDOMBeforeInput = useCallback(
    (event: InputEvent) => {
      if (event.inputType === 'insertFromPaste') {
        runtime.runPaste(() => handleDOMBeforeInput(event));
      } else {
        handleDOMBeforeInput(event);
      }
    },
    [handleDOMBeforeInput, runtime]
  );

  const handleReactBeforeInputFallback = useCallback(
    (text: string) => {
      const fallbackSelection = readRuntimeSelectionRange(editor);
      const request = runTrackedEditableCompositionMutation({
        callback: () =>
          applyModelOwnedBeforeInputMutation({
            command: { inputType: 'insertText', kind: 'insert-text', text },
            data: text,
            editor,
            inputController,
            inputType: 'insertText',
            mergeHistory:
              shouldMergeEditableCompositionHistory(inputController),
            native: false,
            selection: fallbackSelection,
            setComposing,
          }),
        editor,
        inputController,
      }).result;

      if (request) {
        repair.requestEditableRepair(request);
      }
    },
    [editor, inputController, repair, setComposing]
  );
  const handleTrackedReactBeforeInput = useCallback(
    (event: FormEvent<HTMLDivElement>) =>
      runTrackedEditableCompositionMutation({
        callback: () => onBeforeInput?.(event),
        editor,
        inputController,
      }).result,
    [editor, inputController, onBeforeInput]
  );
  const onRuntimeReactBeforeInput = useEditableReactBeforeInputHandler({
    editor,
    handleFallbackInsertText: handleReactBeforeInputFallback,
    onBeforeInput: handleTrackedReactBeforeInput,
    readOnly,
  });

  return {
    onDOMBeforeInput: handleViewDOMBeforeInput,
    onReactBeforeInput: onRuntimeReactBeforeInput,
  };
};
