import type { CompositionEvent } from 'react';

import {
  type EditorMarks,
  type NodeKey,
  PathApi,
  type Range,
  RangeApi,
  SelectionApi,
  type Text,
  TextApi,
} from '../..';
import { withCompositionStamp } from '../../core/composition-stamp';
import {
  hasNonWritableAt,
  publishNonWritableRefusal,
} from '../../core/non-writable';
import { getSelection, isDOMElement, isDOMText } from '../../dom';
import {
  EDITOR_TO_PENDING_INSERTION_MARKS,
  EDITOR_TO_USER_MARKS,
  findEditorDOMRootRuntime,
  hasDOMHostQuirk,
  isAndroidDOMHost,
  isGeckoDOMHost,
  isWebKitDOMHost,
} from '../../dom/internal';
import {
  readEditableDOMSelectionEndpoints,
  writeEditableDOMSelection,
} from '../../dom/plugin/dom-root-runtime';
import {
  closestShadowAware,
  containsShadowAware,
  isDOMInputOrTextArea,
} from '../../dom/utils/dom';
import { supersedeEditableFocusRequests } from '../hooks/focus-plite-editable';
import { ReactEditor, type ReactRuntimeEditor } from '../plugin/react-editor';
import { samePliteRootPoint } from '../view-boundary-graph';
import {
  ANDROID_COMPOSITION_END_DELAY,
  hasAndroidComposition,
  openAndroidComposition,
  scheduleAndroidCompositionEnd,
} from './android-composition';
import { dropsNativeEdits } from './editing-kernel';
import type { EditableCompositionStateSetter } from './input-controller';
import { createNativeGroupingId, updateNativeTextInput } from './input-history';
import type {
  EditableInputController,
  PendingCompositionEnd,
  PendingCompositionInput,
} from './input-state';
import {
  beginEditableCompositionSession,
  cancelCompositionReceipt,
  captureEditableCompositionRuntimeMarks,
  clearEditableCompositionRuntimeState,
  commitUnderCompositionReceipt,
  getEditableNativeGroupingInput,
  hasCommittedCompositionReceipt,
  markEditableCompositionModelCommitted,
  openCompositionReceipt,
  recordEditableCompositionText,
  restoreEditableCompositionRuntimeMarks,
  setEditableCompositionSelectionSource,
  setEditableSelectionOrigin,
  shouldMergeEditableCompositionHistory,
} from './input-state';
import { inputTargetLive, openInputTarget } from './input-target';
import {
  isEditableEventHandled,
  resolveEditableEventTarget,
} from './interaction-owner';
import { hasMountedEditableCompositionOwner } from './mounted-dom-runtimes';
import { dispatchUserText, getUserTextLanding } from './mutation-controller';
import {
  type Editor,
  editorCommands,
  getNodeKey as editorGetNodeKey,
  getRestorableMarks,
  setEditorMarks,
  toInternalRoot,
} from './runtime-editor-api';
import { readRuntimeText } from './runtime-live-state';
import {
  readRuntimeSelection,
  readRuntimeSelectionRange,
} from './runtime-selection-state';
import {
  armModelOwnedTextInputGuard,
  setEditableModelSelectionPreference,
} from './selection-controller';
import { withTypedTextIntent } from './typed-text';

type EditableCompositionHandler = (
  event: CompositionEvent<HTMLDivElement>
) => boolean | void;

type CompositionFinalInputType = 'insertFromComposition' | 'insertText';

export type EditableCompositionLeaseBinding = Readonly<{
  capturePostDeletionHost?: (selection: Range | null) => void;
  flushRender: () => void;
  grant: (selection: Range | null) => void;
  protectLateHost?: (
    selection: Range | null,
    target: EventTarget | null
  ) => void;
  rebuildLine?: (blockKey: NodeKey) => void;
  reenterLine: () => void;
  settleAndFlushRender: () => void;
  settle: () => void;
}>;

type CompositionAttempt<T> =
  | Readonly<{ ok: false }>
  | Readonly<{ ok: true; value: T }>;

const createCompositionFailureScope = () => {
  let firstError: unknown;
  let hasError = false;
  const attempt = <T>(callback: () => T): CompositionAttempt<T> => {
    try {
      return { ok: true, value: callback() };
    } catch (error) {
      if (!hasError) {
        firstError = error;
        hasError = true;
      }

      return { ok: false };
    }
  };

  return {
    attempt,
    hasError: () => hasError,
    throwIfAny: () => {
      if (hasError) throw firstError;
    },
  };
};

export const endCompositionWithoutCommit = (
  inputController: EditableInputController,
  lease: EditableCompositionLeaseBinding | undefined
) => {
  if (inputController.state.pendingCompositionEnd) return;

  const failures = createCompositionFailureScope();

  failures.attempt(() => lease?.settle());
  inputController.domInputRuntime.endComposition();
  cancelCompositionReceipt(inputController);
  failures.throwIfAny();
};

const getCompositionEventText = (event: CompositionEvent<HTMLDivElement>) =>
  event.data || event.nativeEvent.data;

const getNativeCompositionAnchor = (
  editor: ReactRuntimeEditor,
  event: CompositionEvent<HTMLDivElement>,
  selection: Range | null
) => {
  if (!selection || RangeApi.isExpanded(selection)) return null;

  const root = event.currentTarget;
  const domSelection = getSelection(
    root.getRootNode() as Document | ShadowRoot
  );
  const {
    focusNode: anchor,
    focusOffset: anchorOffset,
    isCollapsed,
  } = readEditableDOMSelectionEndpoints(root, domSelection);
  const anchorElement = isDOMElement(anchor) ? anchor : anchor?.parentElement;
  const textHost = anchorElement
    ? closestShadowAware(anchorElement, '[data-editor-node="text"]')
    : null;
  const voidHost = anchorElement
    ? closestShadowAware(anchorElement, '[data-editor-void="true"]')
    : null;

  if (
    !isCollapsed ||
    !ReactEditor.hasEditableTarget(editor, anchor) ||
    !containsShadowAware(root, anchor) ||
    !textHost ||
    !containsShadowAware(root, textHost) ||
    (voidHost && containsShadowAware(root, voidHost))
  ) {
    return null;
  }

  const point = ReactEditor.resolvePoint(editor, [anchor, anchorOffset], {
    exactMatch: false,
  });

  if (
    !point ||
    !samePliteRootPoint(
      point,
      selection.focus,
      toInternalRoot(editor.read((state) => state.view.root()))
    )
  ) {
    return null;
  }
  if (readRuntimeText(editor, selection.focus.path)?.text !== '') return anchor;

  // Chrome writes the preedit into an empty text's zero-width spacer and over
  // an empty line's line break, so the anchor is the text host, which outlives
  // the first composition input.
  return textHost.querySelector('[data-editor-zero-width]') ? textHost : null;
};

// Chrome counts the first preedit's caret from where the replaced selection
// started. The deletion can add a spacer's zero-width character ahead of the
// preedit or remove one from before that start, and either puts the caret one
// letter off. Chrome places the caret before it fires input, so the input
// listener moves it after the preedit.
const keepCaretAfterFirstPreedit = (
  event: CompositionEvent<HTMLDivElement>
) => {
  const root = event.currentTarget;

  // Only Blink suffers the zero-width spacer off-by-one caret drift; writing
  // selection on WebKit/Gecko breaks active IME marked-text composition.
  if (isWebKitDOMHost(root) || isGeckoDOMHost(root)) return;

  const preedit = event.data;
  const tree = root.getRootNode() as Document | ShadowRoot;
  const domSelection = getSelection(tree);
  const {
    focusNode: insertion,
    focusOffset: start,
    isCollapsed,
  } = readEditableDOMSelectionEndpoints(root, domSelection);

  if (!preedit || !isCollapsed || !isDOMText(insertion)) return;
  const end = start + preedit.length;

  root.addEventListener(
    'input',
    () => {
      if (insertion.data.slice(start, end) === preedit) {
        const current = readEditableDOMSelectionEndpoints(
          root,
          getSelection(tree)
        );

        if (
          !current.isCollapsed ||
          (current.focusNode === insertion && current.focusOffset === end)
        ) {
          return;
        }
        writeEditableDOMSelection(
          root,
          {
            anchor: [insertion, end],
            focus: [insertion, end],
          },
          { policy: 'focused' }
        );
      }
    },
    { once: true }
  );
};

const isCompositionEventTargetInput = ({
  event,
}: {
  event: CompositionEvent<HTMLDivElement>;
}) => isDOMInputOrTextArea(resolveEditableEventTarget(event).target);

type CompositionPhase = 'end' | 'start' | 'update';

const sealsComposition = (
  editor: ReactRuntimeEditor,
  inputController: EditableInputController | undefined,
  phase: CompositionPhase
) => {
  if (!inputController) return openInputTarget(editor) === 'sealed';
  const { state } = inputController;

  if (phase === 'start') {
    state.compositionTarget = openInputTarget(editor);

    return state.compositionTarget === 'sealed';
  }
  const target = state.compositionTarget;

  if (phase === 'end') state.compositionTarget = undefined;
  if (target === undefined) return false;

  return !inputTargetLive(editor, target);
};

const preventNoneditableComposition = ({
  editor,
  event,
  inputController,
  lease,
  phase,
  readOnly,
  setComposing,
}: {
  editor: ReactRuntimeEditor;
  event: CompositionEvent<HTMLDivElement>;
  inputController?: EditableInputController;
  lease?: EditableCompositionLeaseBinding;
  phase: CompositionPhase;
  readOnly: boolean;
  setComposing?: EditableCompositionStateSetter;
}) => {
  const selection = readRuntimeSelection(editor);
  const nonWritable = hasNonWritableAt(editor, selection);

  const { target } = resolveEditableEventTarget(event);

  if (!ReactEditor.hasEditableTarget(editor, target)) {
    return false;
  }

  const dropped = dropsNativeEdits(editor, readOnly);
  const sealed = !dropped && sealsComposition(editor, inputController, phase);

  if (!dropped && !sealed && !nonWritable) {
    return false;
  }

  const failures = createCompositionFailureScope();
  const pendingCompositionEnd = inputController?.state.pendingCompositionEnd;
  const wasComposing = Boolean(
    inputController?.state.isComposing || ReactEditor.isComposing(editor)
  );
  const siblingOwnsComposition = inputController
    ? hasMountedEditableCompositionOwner(editor, inputController)
    : false;
  const runtimeMarks = captureEditableCompositionRuntimeMarks(editor);

  const nonWritableOnly = nonWritable && !dropped && !sealed;

  failures.attempt(() => {
    // native-override: cancel native IME composition on read-only, preview, sealed, or non-writable targets
    event.preventDefault();
  });
  if (
    nonWritableOnly &&
    (phase === 'start' || phase === 'end') &&
    hasNonWritableAt(editor, selection, { includeReadOnly: false })
  ) {
    publishNonWritableRefusal(editor, selection, { includeReadOnly: false });
  }
  failures.attempt(() => {
    event.stopPropagation();
  });
  if (pendingCompositionEnd?.ownership === 'editor') {
    failures.attempt(() => pendingCompositionEnd.flush({ publish: false }));
  } else {
    failures.attempt(() => pendingCompositionEnd?.cancel());
  }
  failures.attempt(() =>
    inputController?.state.pendingCompositionEnd?.cancel()
  );
  if (inputController) {
    inputController.state.pendingCompositionEnd = null;
    inputController.domInputRuntime.endComposition();
    failures.attempt(() => endCompositionWithoutCommit(inputController, lease));
  }
  if (wasComposing && setComposing) {
    failures.attempt(() => {
      setComposing(false);
    });
  }
  if (inputController) {
    inputController.state.isComposing = false;
    if (inputController.state.activeIntent === 'composition') {
      inputController.state.activeIntent = null;
    }
    setEditableCompositionSelectionSource(inputController.state, false);
  }
  if (siblingOwnsComposition) {
    failures.attempt(() => {
      restoreEditableCompositionRuntimeMarks(editor, runtimeMarks);
    });
  } else {
    failures.attempt(() => {
      clearEditableCompositionRuntimeState(editor);
    });
  }
  if (phase === 'end' && nonWritable && lease && selection) {
    const startPath = RangeApi.isRange(selection)
      ? RangeApi.start(selection).path
      : SelectionApi.isMultiRange(selection)
        ? RangeApi.start(selection.ranges[selection.primaryIndex]).path
        : SelectionApi.isGrid(selection)
          ? selection.anchorCellPath
          : SelectionApi.isNode(selection)
            ? selection.paths[0]
            : null;
    const blockPath = startPath && startPath.length > 0 ? [startPath[0]] : null;
    const blockKey = blockPath ? editorGetNodeKey(editor, blockPath) : null;

    if (blockKey) {
      failures.attempt(() => {
        lease.rebuildLine?.(blockKey);
      });
    }
  }
  failures.throwIfAny();

  return true;
};

export const commitInsertFromComposition = ({
  preserveComposing = false,
  setComposing,
}: {
  preserveComposing?: boolean;
  setComposing: EditableCompositionStateSetter;
}) => {
  // COMPAT: in Safari, `compositionend` is dispatched after the
  // `beforeinput` for "insertFromComposition". But if we wait for it
  // then we will abort because we're still composing and the selection
  // won't be updated properly.
  // https://www.w3.org/TR/input-events-2/
  if (!preserveComposing) {
    setComposing(false);
  }
};

const claimedSince = (inputController: EditableInputController) => {
  const claimedBefore = hasCommittedCompositionReceipt(inputController);

  return () =>
    !claimedBefore && hasCommittedCompositionReceipt(inputController);
};

const bindReceiptCancel = (inputController: EditableInputController) => {
  const receipt = inputController.state.compositionReceipt;

  return () => {
    if (inputController.state.compositionReceipt === receipt) {
      cancelCompositionReceipt(inputController);
    }
  };
};

const schedulePendingCompositionEnd = ({
  commitFallback,
  discardFallback,
  finishComposing,
  inputController,
  ownership,
  resolveFallbackTarget,
  runOwnedDOMMutation,
  scheduleTask,
  settleLease,
  settledData,
}: {
  commitFallback: (
    shouldCommit: boolean,
    target: Range | null,
    options: Readonly<{ publish: boolean }>
  ) => boolean;
  discardFallback: () => void;
  finishComposing: () => void;
  inputController: EditableInputController;
  ownership: 'external' | 'editor';
  resolveFallbackTarget: () => Range | null;
  runOwnedDOMMutation: (callback: () => void) => void;
  scheduleTask: NonNullable<EditableInputController['scheduleTask']>;
  settleLease?: () => void;
  settledData: string;
}) => {
  inputController.domInputRuntime.setCompositionPhase('final-input-ready');
  let active = true;
  let cancelScheduledTask = () => {};
  let claimedInput: PendingCompositionInput | null = null;
  let controller: PendingCompositionEnd;
  let publishCompletion = true;
  let runScheduledTask: (() => void) | null = null;
  let settledInput: {
    data: string;
    inputTypes: readonly CompositionFinalInputType[];
  } = {
    data: settledData,
    inputTypes: ['insertFromComposition', 'insertText'],
  };

  const clear = () => {
    if (inputController.state.pendingCompositionEnd === controller) {
      inputController.state.pendingCompositionEnd = null;
    }
  };
  const takeScheduledCancellation = () => {
    const cancel = cancelScheduledTask;

    cancelScheduledTask = () => {};
    runScheduledTask = null;
    cancel();
  };
  const cancel = () => {
    if (!active) return;

    active = false;
    const failures = createCompositionFailureScope();
    const pendingInput = claimedInput;

    claimedInput = null;
    failures.attempt(takeScheduledCancellation);
    failures.attempt(() => pendingInput?.discard());
    failures.attempt(discardFallback);
    clear();
    failures.throwIfAny();
  };
  const installSettledTombstone = () => {
    let cancelExpiry = () => {};
    const cancelReceipt = bindReceiptCancel(inputController);
    const tombstone: PendingCompositionEnd = Object.freeze({
      cancel: () => {
        const failures = createCompositionFailureScope();

        if (inputController.state.pendingCompositionEnd === tombstone) {
          inputController.state.pendingCompositionEnd = null;
        }
        cancelReceipt();
        failures.attempt(cancelExpiry);
        failures.throwIfAny();
      },
      data: settledInput.data,
      inputTypes: settledInput.inputTypes,
      ownership: 'settled',
      phase: 'settled',
    });

    inputController.state.pendingCompositionEnd = tombstone;
    try {
      cancelExpiry = scheduleTask(
        'model',
        'clear-composition-end-tombstone',
        () => {
          tombstone.cancel();
        },
        {
          key: 'composition-end-tombstone',
          timing: 'timeout',
        }
      );
    } catch {
      // Keep the one-shot guard. A later final input, composition start, or
      // runtime teardown still clears it when expiry cannot be scheduled.
    }
  };
  const schedule = (callback: (settle: () => void) => void) => {
    const run = () => {
      if (!active) return;

      inputController.domInputRuntime.setCompositionPhase('committing');
      runScheduledTask = null;
      cancelScheduledTask = () => {};
      let settled = false;
      let enteredOwnedMutation = false;
      const failures = createCompositionFailureScope();

      failures.attempt(() => {
        runOwnedDOMMutation(() => {
          enteredOwnedMutation = true;
          failures.attempt(() =>
            callback(() => {
              if (settled) return;
              settled = true;
              installSettledTombstone();
            })
          );
        });
      });
      active = false;
      if (!enteredOwnedMutation) {
        const pendingInput = claimedInput;

        claimedInput = null;
        failures.attempt(() => pendingInput?.discard());
        failures.attempt(discardFallback);
        if (publishCompletion) failures.attempt(finishComposing);
      }
      if (settleLease) {
        failures.attempt(() => runOwnedDOMMutation(settleLease));
      }
      clear();
      if (
        !settled &&
        inputController.state.compositionReceipt?.status === 'pending'
      ) {
        failures.attempt(() =>
          scheduleTask(
            'model',
            'expire-composition-receipt',
            bindReceiptCancel(inputController),
            { timing: 'timeout' }
          )
        );
      }
      failures.throwIfAny();
    };

    runScheduledTask = run;
    cancelScheduledTask = scheduleTask('model', 'finish-composition-end', run, {
      timing: 'timeout',
    });
  };

  if (ownership === 'external') {
    const externalController: PendingCompositionEnd = Object.freeze({
      cancel,
      ownership,
      phase: 'end-pending',
    });

    controller = externalController;
  } else {
    const replaceWithInput = (input: PendingCompositionInput) => {
      if (
        !active ||
        inputController.state.pendingCompositionEnd !== controller
      ) {
        input.discard();
        return false;
      }
      if (claimedInput) {
        input.discard();
        return true;
      }

      claimedInput = input;
      settledInput = {
        data: input.data,
        inputTypes: ['insertFromComposition', 'insertText'],
      };
      const setupFailures = createCompositionFailureScope();

      setupFailures.attempt(takeScheduledCancellation);
      setupFailures.attempt(() => {
        schedule((settle) => {
          const pendingInput = claimedInput;

          if (!pendingInput) return;

          claimedInput = null;
          let committed = false;
          const failures = createCompositionFailureScope();
          const claimed = claimedSince(inputController);

          if (inputController.state.compositionSession?.modelCommitted) {
            settle();
          }
          const fallbackTarget = failures.attempt(resolveFallbackTarget);

          if (fallbackTarget.ok) {
            const commit = failures.attempt(() =>
              pendingInput.commit(fallbackTarget.value, {
                publish: publishCompletion,
              })
            );

            if (!commit.ok) {
              if (
                claimed() ||
                inputController.state.compositionSession?.modelCommitted
              ) {
                settle();
              }
            } else if (commit.value || claimed()) {
              committed = true;
              settle();
              failures.attempt(() =>
                commitFallback(false, null, { publish: publishCompletion })
              );
            } else {
              const fallback = failures.attempt(() =>
                commitFallback(true, fallbackTarget.value, {
                  publish: publishCompletion,
                })
              );

              if (!fallback.ok) {
                if (
                  claimed() ||
                  inputController.state.compositionSession?.modelCommitted
                ) {
                  settle();
                }
              } else if (fallback.value || claimed()) {
                committed = true;
                settle();
              }
            }
          }

          failures.attempt(discardFallback);
          if (publishCompletion) failures.attempt(finishComposing);
          failures.throwIfAny();
          if (committed && publishCompletion) pendingInput.complete();
        });
      });

      if (setupFailures.hasError()) {
        setupFailures.attempt(cancel);
        setupFailures.attempt(finishComposing);
        setupFailures.throwIfAny();
      }

      return true;
    };

    const flush = ({ publish = true } = {}) => {
      if (!active || !runScheduledTask) return false;

      publishCompletion = publish;
      const run = runScheduledTask;
      const failures = createCompositionFailureScope();

      failures.attempt(takeScheduledCancellation);
      failures.attempt(run);
      failures.throwIfAny();
      return true;
    };

    const pliteController: PendingCompositionEnd = Object.freeze({
      cancel,
      flush,
      ownership,
      get phase(): 'end-pending' | 'input-claimed' {
        return claimedInput ? 'input-claimed' : 'end-pending';
      },
      replaceWithInput,
    });

    controller = pliteController;
  }

  const setupFailures = createCompositionFailureScope();

  setupFailures.attempt(() =>
    inputController.state.pendingCompositionEnd?.cancel()
  );
  inputController.state.pendingCompositionEnd = controller;
  setupFailures.attempt(() => {
    schedule((settle) => {
      const failures = createCompositionFailureScope();
      const claimed = claimedSince(inputController);

      if (
        ownership === 'editor' &&
        inputController.state.compositionSession?.modelCommitted
      ) {
        settle();
      }
      if (ownership === 'editor') {
        const fallbackTarget = failures.attempt(resolveFallbackTarget);

        if (fallbackTarget.ok) {
          const fallback = failures.attempt(() =>
            commitFallback(true, fallbackTarget.value, {
              publish: publishCompletion,
            })
          );

          if (
            (fallback.ok && fallback.value) ||
            claimed() ||
            inputController.state.compositionSession?.modelCommitted
          ) {
            settle();
          }
        }
      } else {
        cancelCompositionReceipt(inputController);
      }

      failures.attempt(discardFallback);
      if (publishCompletion) failures.attempt(finishComposing);
      failures.throwIfAny();
    });
  });
  if (setupFailures.hasError()) {
    setupFailures.attempt(cancel);
    setupFailures.attempt(finishComposing);
    setupFailures.throwIfAny();
  }
};

export const commitChromeCompositionEndFallback = ({
  editor,
  historyCompositionId,
  inputController,
  mergeHistory = false,
  rootElement,
  shouldCommit = true,
  target,
  text,
}: {
  editor: Editor;
  historyCompositionId?: number;
  inputController?: EditableInputController;
  mergeHistory?: boolean;
  rootElement?: HTMLElement | null;
  shouldCommit?: boolean;
  target: Range | null;
  text: string | null | undefined;
}): boolean => {
  // COMPAT: Some browsers do not fire a usable `insertFromComposition`
  // beforeinput. If the composed text reached the DOM but not the model,
  // commit it from compositionend.
  const rootRuntime = findEditorDOMRootRuntime(editor);
  const suppressFallback =
    (rootElement
      ? isWebKitDOMHost(rootElement) ||
        hasDOMHostQuirk(rootElement, 'compositionend-precedes-final-input')
      : rootRuntime?.isWebKitHost ||
        rootRuntime?.hasHostQuirk('compositionend-precedes-final-input')) ??
    false;

  if (suppressFallback || !text) {
    return false;
  }

  const placeholderMarks = EDITOR_TO_PENDING_INSERTION_MARKS.get(editor);
  EDITOR_TO_PENDING_INSERTION_MARKS.delete(editor);
  const firstFailure: { error: unknown; hasError: boolean } = {
    error: undefined,
    hasError: false,
  };
  const captureFailure = (callback: () => void) => {
    try {
      callback();
    } catch (error) {
      if (!firstFailure.hasError) {
        firstFailure.error = error;
        firstFailure.hasError = true;
      }
    }
  };
  const finishCleanup = () => {
    captureFailure(() => {
      clearEditableCompositionRuntimeState(editor);
    });
  };

  const end = () => {
    finishCleanup();
    if (firstFailure.hasError) throw firstFailure.error;
  };

  if (!shouldCommit || !target) {
    end();

    return false;
  }

  return commitUnderCompositionReceipt(inputController, (claimed) => {
    if (!claimed) {
      end();

      return false;
    }

    const childrenBefore = editor.read((state) => state.children());

    captureFailure(() => {
      // Ensure we insert text with the marks the user was actually seeing.
      if (placeholderMarks !== undefined) {
        EDITOR_TO_USER_MARKS.set(
          editor,
          editor.read(() => getRestorableMarks(editor))
        );
        setEditorMarks(editor, placeholderMarks);
      }

      const landing = getUserTextLanding(editor, {
        inputType: 'insertFromComposition',
        marks: placeholderMarks,
        replayed: false,
        target,
      });
      const insertCompositionText: Parameters<
        typeof updateNativeTextInput
      >[1] = (tx) =>
        dispatchUserText(editor, tx, {
          composed: true,
          landing,
          marks: placeholderMarks,
          target,
          text,
        });

      const input = inputController
        ? getEditableNativeGroupingInput(
            inputController,
            true,
            historyCompositionId
          )
        : (() => {
            const origin = createNativeGroupingId();

            return {
              origin,
              ...(mergeHistory ? { composition: origin } : {}),
            };
          })();

      withTypedTextIntent(
        editor,
        inputController,
        { inputType: 'insertFromComposition', text },
        () => updateNativeTextInput(editor, insertCompositionText, input)
      );
    });
    finishCleanup();
    const committed =
      editor.read((state) => state.children()) !== childrenBefore;

    if (firstFailure.hasError) throw firstFailure.error;

    return committed;
  });
};

export const applyEditableCompositionEnd = ({
  editor,
  event,
  inputController,
  onCompositionEnd,
  lease,
  readOnly = false,
  requestModelSelectionExportAfterRender,
  runOwnedDOMMutation,
  scheduleTask,
  setComposing,
}: {
  editor: ReactRuntimeEditor;
  event: CompositionEvent<HTMLDivElement>;
  inputController: EditableInputController;
  lease?: EditableCompositionLeaseBinding;
  onCompositionEnd?: EditableCompositionHandler;
  readOnly?: boolean;
  requestModelSelectionExportAfterRender: () => void;
  runOwnedDOMMutation: (callback: () => void) => void;
  scheduleTask: NonNullable<EditableInputController['scheduleTask']>;
  setComposing: EditableCompositionStateSetter;
}) => {
  const clearCompositionIntent = () => {
    if (inputController.state.activeIntent === 'composition') {
      inputController.state.activeIntent = null;
    }
  };

  if (isCompositionEventTargetInput({ event })) {
    clearCompositionIntent();
    return;
  }
  if (
    preventNoneditableComposition({
      editor,
      event,
      inputController,
      lease,
      phase: 'end',
      readOnly,
      setComposing,
    })
  ) {
    clearCompositionIntent();
    return;
  }
  const { target: eventTarget } = resolveEditableEventTarget(event);

  if (ReactEditor.hasSelectableTarget(editor, eventTarget)) {
    const wasComposing = ReactEditor.isComposing(editor);
    const runtimeOwnsComposing = inputController.state.isComposing;
    const compositionText =
      getCompositionEventText(event) ??
      inputController.state.compositionSession?.text;
    const isCancel =
      compositionText === '' &&
      !inputController.state.compositionSession?.modelCommitted;

    // Chrome drops an empty line's text host when it cancels the preedit, and
    // React cannot render into a host it no longer has, so the lease settles
    // before onCompositionEnd can commit a render.
    if (wasComposing && isCancel && !isAndroidDOMHost(event)) {
      lease?.settle();
    }

    const compositionEndIsExternallyOwned =
      isEditableEventHandled({ event, handler: onCompositionEnd }) ||
      isAndroidDOMHost(event);
    const finishComposing = () => {
      try {
        if (runtimeOwnsComposing && ReactEditor.isComposing(editor)) {
          setComposing(false);
        }
      } finally {
        inputController.domInputRuntime.endComposition();
        clearCompositionIntent();
      }
    };

    if (isAndroidDOMHost(event) && hasAndroidComposition(inputController)) {
      scheduleAndroidCompositionEnd({
        text: getCompositionEventText(event),
        delay: ANDROID_COMPOSITION_END_DELAY,
        editor,
        inputController,
        scheduleTask,
        setComposing,
      });
      return;
    }
    if (isAndroidDOMHost(event) || !wasComposing) {
      // Safari's direct route commits before compositionend.
      lease?.settle();
      clearEditableCompositionRuntimeState(editor);
      inputController.domInputRuntime.endComposition();
      cancelCompositionReceipt(inputController);
      clearCompositionIntent();
      return;
    }
    if (inputController.state.pendingCompositionEnd) {
      if (inputController.state.pendingCompositionEnd.ownership === 'settled') {
        clearCompositionIntent();
      }
      return;
    }

    if (compositionEndIsExternallyOwned) {
      schedulePendingCompositionEnd({
        commitFallback: () => false,
        discardFallback: () => {
          clearEditableCompositionRuntimeState(editor);
        },
        finishComposing,
        inputController,
        ownership: 'external',
        resolveFallbackTarget: () => null,
        runOwnedDOMMutation,
        scheduleTask,
        settleLease: lease?.settle,
        settledData: '',
      });
      return;
    }

    const rootElement = event.currentTarget;

    if (isCancel) {
      const failures = createCompositionFailureScope();

      failures.attempt(() => {
        clearEditableCompositionRuntimeState(editor);
      });
      cancelCompositionReceipt(inputController);
      failures.attempt(finishComposing);
      failures.throwIfAny();
      return;
    }

    const mergeHistory = shouldMergeEditableCompositionHistory(inputController);
    const historyCompositionId =
      inputController.domInputRuntime.compositionEpoch?.historyCompositionId;
    const target = readRuntimeSelectionRange(editor);
    const targetAnchor =
      target &&
      editor.anchor(target, {
        association: 'inward',
        deletion: 'nearest',
      });
    let targetReleased = false;
    const releaseTarget = () => {
      if (targetReleased) return null;

      targetReleased = true;
      return targetAnchor?.release() ?? null;
    };
    const commitCompositionEndFallback = (
      shouldCommit: boolean,
      liveTarget: Range | null,
      { publish }: Readonly<{ publish: boolean }>
    ) => {
      if (shouldCommit && !liveTarget) return false;
      const childrenBefore = editor.read((state) => state.children());
      const failures = createCompositionFailureScope();
      const fallback = failures.attempt(() =>
        commitChromeCompositionEndFallback({
          editor,
          historyCompositionId,
          inputController,
          mergeHistory,
          rootElement,
          shouldCommit:
            shouldCommit &&
            wasComposing &&
            !inputController.state.compositionSession?.modelCommitted,
          target: liveTarget,
          text: compositionText,
        })
      );
      const childrenAfter = failures.attempt(() =>
        editor.read((state) => state.children())
      );

      if (childrenAfter.ok && childrenAfter.value !== childrenBefore) {
        failures.attempt(() => {
          markEditableCompositionModelCommitted(inputController);
        });
      }

      if (fallback.ok && fallback.value && publish) {
        failures.attempt(() => {
          setEditableModelSelectionPreference({
            inputController,
            preferModelSelection: true,
            reason: 'composition',
            selectionSource: 'model-owned',
          });
        });
        failures.attempt(() => {
          armModelOwnedTextInputGuard({ inputController });
        });
        failures.attempt(() => {
          setEditableSelectionOrigin(
            inputController.state,
            'programmatic-export'
          );
        });
        failures.attempt(requestModelSelectionExportAfterRender);
      }

      failures.throwIfAny();

      return fallback.ok && fallback.value;
    };

    schedulePendingCompositionEnd({
      commitFallback: commitCompositionEndFallback,
      discardFallback: () => {
        const failures = createCompositionFailureScope();

        failures.attempt(releaseTarget);
        failures.attempt(() => {
          clearEditableCompositionRuntimeState(editor);
        });
        failures.throwIfAny();
      },
      finishComposing,
      inputController,
      ownership: 'editor',
      resolveFallbackTarget: releaseTarget,
      runOwnedDOMMutation,
      scheduleTask,
      settleLease: lease?.settle,
      settledData: compositionText ?? '',
    });

    return;
  }

  clearCompositionIntent();
};

export const applyEditableCompositionStart = ({
  editor,
  event,
  inputController,
  lease,
  onCompositionStart,
  readOnly = false,
  setComposing,
}: {
  editor: ReactRuntimeEditor;
  event: CompositionEvent<HTMLDivElement>;
  inputController?: EditableInputController;
  lease?: EditableCompositionLeaseBinding;
  onCompositionStart?: EditableCompositionHandler;
  readOnly?: boolean;
  setComposing: EditableCompositionStateSetter;
}) => {
  if (isCompositionEventTargetInput({ event })) {
    return;
  }
  if (
    preventNoneditableComposition({
      editor,
      event,
      inputController,
      lease,
      phase: 'start',
      readOnly,
      setComposing,
    })
  ) {
    return;
  }
  const { target } = resolveEditableEventTarget(event);

  if (ReactEditor.hasSelectableTarget(editor, target)) {
    // The browser owns the preedit caret, so no settling focus request may
    // write the model selection over it.
    supersedeEditableFocusRequests(editor);
    const pendingCompositionEnd = inputController?.state.pendingCompositionEnd;

    if (pendingCompositionEnd?.ownership === 'editor') {
      pendingCompositionEnd.flush();
    } else {
      pendingCompositionEnd?.cancel();
    }
    inputController?.state.pendingCompositionEnd?.cancel();
    if (inputController) inputController.state.pendingCompositionEnd = null;
    clearEditableCompositionRuntimeState(editor);
    inputController?.domInputRuntime.clearOwnerAfterDeletion();

    if (isEditableEventHandled({ event, handler: onCompositionStart })) {
      return;
    }
    if (isAndroidDOMHost(event)) {
      if (inputController) {
        openAndroidComposition({ editor, inputController, setComposing });
      }
      return;
    }

    lease?.settleAndFlushRender();
    const marks = editor.read((state) => state.marks());
    const selection = readRuntimeSelectionRange(editor);
    const nativeAnchor = getNativeCompositionAnchor(editor, event, selection);
    const replaced =
      selection && RangeApi.isExpanded(selection) ? selection : null;

    lease?.grant(selection);

    if (inputController) {
      beginEditableCompositionSession(inputController, {
        historyMergePending: editor.read.selection.isExpanded(),
        nativeAnchor,
        ownerAfterDeletion: replaced !== null,
      });
      openCompositionReceipt(editor, inputController);
      inputController.state.activeIntent = 'composition';
    }

    setComposing(true);

    if (replaced) {
      updateNativeTextInput(
        editor,
        (tx) => {
          // Deletes the selection as typing over it does. deleteSlice would
          // drop a whole selected line and compose into a neighboring one.
          withCompositionStamp(
            editor,
            { place: RangeApi.start(replaced) },
            () => tx.command(editorCommands.insertText, { text: '' })
          );
        },
        inputController
          ? getEditableNativeGroupingInput(inputController, true)
          : { origin: createNativeGroupingId() }
      );
      // Commit the replaced-range deletion before the browser mutates or
      // deletes the pre-composition DOM spans.
      lease?.flushRender();
      lease?.capturePostDeletionHost?.(readRuntimeSelectionRange(editor));
    }

    const caretText = selection
      ? readRuntimeText(editor, selection.anchor.path)
      : null;
    const typing = { ...editor.read((state) => state.marks()), text: '' };
    const inOneText =
      !!selection &&
      PathApi.equals(selection.anchor.path, selection.focus.path);
    const continuesCaretText = (composed: Text) =>
      !!caretText &&
      TextApi.equals(caretText, composed, { loose: true }) &&
      (!inOneText || TextApi.equals(typing, composed, { loose: true }));

    if (
      marks &&
      Object.keys(marks).length > 0 &&
      !continuesCaretText(marks as Text)
    ) {
      EDITOR_TO_PENDING_INSERTION_MARKS.set(editor, marks);
      setEditorMarks(editor, marks);
    }
  }
};

export const applyEditableCompositionUpdate = ({
  editor,
  event,
  inputController,
  lease,
  onCompositionUpdate,
  readOnly = false,
  setComposing,
}: {
  editor: ReactRuntimeEditor;
  event: CompositionEvent<HTMLDivElement>;
  inputController?: EditableInputController;
  lease?: EditableCompositionLeaseBinding;
  onCompositionUpdate?: EditableCompositionHandler;
  readOnly?: boolean;
  setComposing: EditableCompositionStateSetter;
}) => {
  if (isCompositionEventTargetInput({ event })) {
    return;
  }
  if (
    preventNoneditableComposition({
      editor,
      event,
      inputController,
      lease,
      phase: 'update',
      readOnly,
      setComposing,
    })
  ) {
    return;
  }

  const { target } = resolveEditableEventTarget(event);

  if (ReactEditor.hasSelectableTarget(editor, target)) {
    const compositionUpdateIsExternallyOwned = isEditableEventHandled({
      event,
      handler: onCompositionUpdate,
    });

    if (!compositionUpdateIsExternallyOwned) {
      if (inputController) {
        inputController.state.activeIntent = 'composition';
      }
      if (isAndroidDOMHost(event)) {
        // An update after a forced end opens a new run on the committed text.
        if (inputController) {
          openAndroidComposition({ editor, inputController, setComposing });
        }
      } else if (!ReactEditor.isComposing(editor)) {
        lease?.protectLateHost?.(readRuntimeSelectionRange(editor), target);
        if (inputController) {
          beginEditableCompositionSession(inputController);
          openCompositionReceipt(editor, inputController);
        }
        setComposing(true);
      } else if (
        inputController?.domInputRuntime.compositionEpoch?.ownerAfterDeletion
      ) {
        const currentSelection = readRuntimeSelectionRange(editor);
        const nativeAnchor = getNativeCompositionAnchor(
          editor,
          event,
          currentSelection
        );

        if (nativeAnchor) {
          lease?.protectLateHost?.(currentSelection, nativeAnchor);
        }
        inputController.domInputRuntime.decideOwnerAfterDeletion(nativeAnchor);
        if (nativeAnchor) keepCaretAfterFirstPreedit(event);
      }
    }
  }

  const compositionText = getCompositionEventText(event);
  if (compositionText && inputController) {
    recordEditableCompositionText(inputController, compositionText);
  }
};

export const syncPendingInsertionMarks = ({
  editor,
  marks,
}: {
  editor: Editor;
  marks: EditorMarks | null;
}) => {
  if (ReactEditor.isComposing(editor as ReactRuntimeEditor)) return;

  const selection = readRuntimeSelectionRange(editor);
  if (selection) {
    const { anchor } = selection;
    const text = readRuntimeText(editor, anchor.path);

    // While marks isn't a 'complete' text, we can still use loose TextApi.equals
    // here which only compares marks anyway.
    if (
      text &&
      marks &&
      !TextApi.equals(text, marks as Text, { loose: true })
    ) {
      EDITOR_TO_PENDING_INSERTION_MARKS.set(editor, marks);
      return;
    }
  }

  EDITOR_TO_PENDING_INSERTION_MARKS.delete(editor);
};
