import { childrenGet, selectionGet } from '../../core';
import { comparePoints } from '../../core/clone';
import { getSelectionForEditable } from '../../dom/selection-writes';
import type { CrashCapsuleModifier } from '../crash-capsule';
import {
  cloneSelectionForTrace,
  findFirstLeafPoint,
  findLastLeafPoint,
  isApplePlatform,
  isEventOwnedByThisEditable,
  isInternalControlTarget,
  isRangeSelection,
} from './helpers';
import { classifyBeforeInput } from './kernel-trace';
import type { BrowserHandleContext } from './types';

export interface BrowserHandleEventHooks {
  readonly detach: () => void;
  readonly takeMutationRecords: () => void;
}

export function attachBrowserHandleEvents(
  ctx: BrowserHandleContext
): BrowserHandleEventHooks {
  const {
    crashCapsule,
    doc,
    kernelTrace,
    options,
    readCurrentModelRange,
    scheduleMicrotask,
    state,
    syncTextHostsAndRepair,
  } = ctx;
  const { editable, editor, root } = options;

  const isOwned = (target: EventTarget | null) =>
    isEventOwnedByThisEditable(editable, target);
  const isInternal = (target: EventTarget | null) =>
    isInternalControlTarget(editable, target);

  const onCompositionStart = (rawEvent: Event) => {
    if (!isOwned(rawEvent.target) || isInternal(rawEvent.target)) return;
    state.isComposing = true;
    state.nativeInputActive = true;
    crashCapsule.push({
      kind: 'compositionstart',
      selectionBefore: readCurrentModelRange(),
    });
    kernelTrace.push('compositionstart', {
      intent: 'composition',
      nativeAllowed: true,
      ownership: 'native-allowed',
      stateAfter: 'composition',
      stateBefore: 'idle',
    });
  };

  const onCompositionEnd = (rawEvent: Event) => {
    if (!isOwned(rawEvent.target) || isInternal(rawEvent.target)) return;
    state.isComposing = false;
    state.nativeInputActive = false;
    const compData =
      typeof (rawEvent as CompositionEvent).data === 'string'
        ? (rawEvent as CompositionEvent).data
        : undefined;
    crashCapsule.push({
      kind: 'compositionend',
      selectionAfter: readCurrentModelRange(),
      ...(compData !== undefined ? { text: compData } : {}),
    });
    kernelTrace.push('compositionend', {
      intent: 'composition',
      nativeAllowed: true,
      ownership: 'native-allowed',
      stateAfter: 'idle',
      stateBefore: 'composition',
    });
  };

  const onFocusTrace = () => {
    state.physicsMonitor?.noteFocus();
    crashCapsule.push({
      kind: 'focus',
      selectionAfter: readCurrentModelRange(),
    });
  };

  const onBlurTrace = () => {
    const prevState = state.isComposing ? 'composition' : 'idle';
    state.isComposing = false;
    state.nativeInputActive = false;
    state.physicsMonitor?.noteBlur();
    crashCapsule.push({
      kind: 'blur',
      selectionBefore: readCurrentModelRange(),
    });
    kernelTrace.push('blur', {
      nativeAllowed: true,
      ownership: 'native-allowed',
      stateAfter: 'idle',
      stateBefore: prevState,
    });
  };

  const onUserScrollIntent = () => {
    state.physicsMonitor?.noteExplicitScroll();
  };

  const onDocPointerDown = (rawEvent: Event) => {
    const { target } = rawEvent;
    if (target instanceof Node && !editable.contains(target)) {
      state.physicsMonitor?.noteOutsidePointerDown();
    }
  };

  const onKeyDownTrace = (rawEvent: Event) => {
    if (!isOwned(rawEvent.target)) return;
    if (isInternal(rawEvent.target)) {
      kernelTrace.push('keydown', {
        command: null,
        intent: 'internal-control',
        nativeAllowed: true,
        ownership: 'native-allowed',
        selectionPolicy: { kind: 'none', reason: 'internal-control' },
        targetOwner: 'internal-control',
      });
      return;
    }
    const event = rawEvent as KeyboardEvent;
    const sel = selectionGet(editor);
    const selBefore = cloneSelectionForTrace(sel);
    const { key } = event;
    const isApple = isApplePlatform(doc);
    const modifiers: CrashCapsuleModifier[] = [];
    if (event.altKey) modifiers.push('alt');
    if (event.ctrlKey) modifiers.push('ctrl');
    if (event.metaKey) modifiers.push('meta');
    if (event.shiftKey) modifiers.push('shift');
    crashCapsule.push({
      ...(event.code ? { code: event.code } : {}),
      ...(key ? { key } : {}),
      kind: 'keydown',
      ...(modifiers.length > 0 ? { modifiers } : {}),
      selectionBefore: readCurrentModelRange(),
    });

    if (key === 'Backspace' || key === 'Delete') {
      const isExpanded =
        isRangeSelection(sel) && comparePoints(sel.anchor, sel.focus) !== 0;
      const direction = key === 'Delete' ? 'forward' : 'backward';
      const unit =
        event.altKey || event.ctrlKey
          ? 'word'
          : event.metaKey
            ? 'line'
            : undefined;
      const command = isExpanded
        ? { kind: 'delete-slice' }
        : { direction, kind: 'delete', ...(unit ? { unit } : {}) };
      state.nextEditEpochId += 1;
      const deleteEpochId = state.nextEditEpochId;
      state.activeDeleteEpochId = deleteEpochId;
      state.recordedRepairSelChangeEpoch = null;
      const entry = kernelTrace.push('keydown', {
        command,
        epochId: deleteEpochId,
        intent: 'delete',
        nativeAllowed: false,
        ownership: 'model-owned',
        selectionBefore: selBefore,
        selectionPolicy: { kind: 'preserve-model', reason: 'model-owned' },
      });
      scheduleMicrotask(() => {
        const afterSel = cloneSelectionForTrace(selectionGet(editor));
        entry.selectionAfter = afterSel;
        kernelTrace.push('repair', {
          command: null,
          epochId: deleteEpochId,
          intent: null,
          nativeAllowed: false,
          ownership: 'model-owned',
          repairPolicy: { kind: 'repair-caret', reason: 'repair-caret' },
          selectionAfter: afterSel,
          selectionBefore: selBefore,
          selectionChangeOrigin: 'repair-induced',
          selectionPolicy: { kind: 'preserve-model', reason: 'model-owned' },
          selectionSource: 'model-owned',
        });
        scheduleMicrotask(() => {
          if (state.activeDeleteEpochId === deleteEpochId) {
            state.activeDeleteEpochId = null;
          }
        });
      });
      return;
    }

    if (
      (key === 'Enter' && !event.metaKey && !event.ctrlKey && !event.altKey) ||
      (isApple &&
        event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !event.shiftKey &&
        key?.toLowerCase() === 'o')
    ) {
      const isOpenLine = key !== 'Enter';
      const entry = kernelTrace.push('keydown', {
        command: {
          kind: 'insert-break',
          variant: isOpenLine
            ? 'open-line'
            : event.shiftKey
              ? 'soft'
              : 'paragraph',
        },
        intent: 'insert-break',
        nativeAllowed: false,
        ownership: 'model-owned',
        selectionBefore: selBefore,
        selectionPolicy: { kind: 'preserve-model', reason: 'model-owned' },
      });
      scheduleMicrotask(() => {
        entry.selectionAfter = cloneSelectionForTrace(selectionGet(editor));
      });
      return;
    }

    if (
      key === 'ArrowLeft' ||
      key === 'ArrowRight' ||
      key === 'ArrowUp' ||
      key === 'ArrowDown'
    ) {
      const isHorizontal = key === 'ArrowLeft' || key === 'ArrowRight';
      const reverse = key === 'ArrowLeft' || key === 'ArrowUp';
      const extend = event.shiftKey;
      const isWordMod =
        isHorizontal &&
        !event.metaKey &&
        ((isApple && event.altKey && !event.ctrlKey) ||
          (event.ctrlKey && !event.altKey));
      const isLineBoundaryMod =
        isHorizontal && event.metaKey && !event.ctrlKey && !event.altKey;
      const isAltVerticalLine =
        !isHorizontal && event.altKey && !event.metaKey && !event.ctrlKey;

      let isVerticalBoundaryLine = false;
      if (
        !isHorizontal &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        isRangeSelection(sel) &&
        comparePoints(sel.anchor, sel.focus) === 0
      ) {
        const children = childrenGet(editor, root);
        if (key === 'ArrowUp') {
          const firstPt = findFirstLeafPoint(children);
          if (firstPt && comparePoints(sel.anchor, firstPt) === 0) {
            isVerticalBoundaryLine = true;
          }
        } else if (key === 'ArrowDown') {
          const lastPt = findLastLeafPoint(children);
          if (lastPt && comparePoints(sel.anchor, lastPt) === 0) {
            isVerticalBoundaryLine = true;
          }
        }
      }

      const pushModelMove = (axis: string, reason: string) => {
        const command: Record<string, unknown> = {
          axis,
          ...(extend ? { extend: true } : {}),
          kind: 'move-selection',
          ...(reverse ? { reverse: true } : {}),
        };
        const entry = kernelTrace.push('keydown', {
          command,
          intent: 'move-selection',
          movement: {
            axis,
            extend,
            key,
            ownership: 'model-owned',
            reason,
            reverse,
          },
          nativeAllowed: false,
          ownership: 'model-owned',
          selectionBefore: selBefore,
          selectionPolicy: { kind: 'preserve-model', reason: 'model-owned' },
        });
        scheduleMicrotask(() => {
          entry.selectionAfter = cloneSelectionForTrace(selectionGet(editor));
        });
      };

      if (isWordMod) {
        pushModelMove('word', 'model-word-boundary');
        return;
      }
      if (isLineBoundaryMod) {
        pushModelMove('line-boundary', 'model-line-boundary');
        return;
      }
      if (isAltVerticalLine || isVerticalBoundaryLine) {
        pushModelMove('line', 'model-line-browser');
        return;
      }
      if (isHorizontal && !event.ctrlKey && !event.metaKey && !event.altKey) {
        pushModelMove('horizontal', 'model-horizontal-inline-void');
        return;
      }
      if (!isHorizontal && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const entry = kernelTrace.push('keydown', {
          command: null,
          intent: 'native-selection-move',
          movement: {
            axis: 'vertical',
            extend,
            key,
            ownership: 'native-allowed',
            reason: 'native-vertical-layout',
            reverse,
          },
          nativeAllowed: true,
          ownership: 'native-allowed',
          selectionBefore: selBefore,
          selectionPolicy: { kind: 'none', reason: 'not-requested' },
        });
        scheduleMicrotask(() => {
          entry.selectionAfter = cloneSelectionForTrace(selectionGet(editor));
        });
        return;
      }
    }

    if (
      (key === 'Home' ||
        key === 'End' ||
        (isApple &&
          event.ctrlKey &&
          !event.metaKey &&
          !event.altKey &&
          (key?.toLowerCase() === 'a' || key?.toLowerCase() === 'e'))) &&
      !event.altKey
    ) {
      const reverse = key === 'Home' || key?.toLowerCase() === 'a';
      const extend = event.shiftKey;
      const command: Record<string, unknown> = {
        axis: 'line-boundary',
        ...(extend ? { extend: true } : {}),
        kind: 'move-selection',
        ...(reverse ? { reverse: true } : {}),
      };
      const entry = kernelTrace.push('keydown', {
        command,
        intent: 'move-selection',
        movement: {
          axis: 'line-boundary',
          extend,
          key,
          ownership: 'model-owned',
          reason: 'model-line-boundary',
          reverse,
        },
        nativeAllowed: false,
        ownership: 'model-owned',
        selectionBefore: selBefore,
        selectionPolicy: { kind: 'preserve-model', reason: 'model-owned' },
      });
      scheduleMicrotask(() => {
        entry.selectionAfter = cloneSelectionForTrace(selectionGet(editor));
      });
    }
  };

  const onBeforeInputFlag = (rawEvent: Event) => {
    if (!isOwned(rawEvent.target) || isInternal(rawEvent.target)) return;
    state.nativeInputActive = true;
    const event = rawEvent as InputEvent;
    const classified = classifyBeforeInput(event);
    const inputText =
      typeof event.data === 'string'
        ? event.data
        : (event.dataTransfer?.getData('text/plain') ?? undefined);
    crashCapsule.push({
      ...(event.inputType ? { inputType: event.inputType } : {}),
      kind: 'beforeinput',
      selectionBefore: readCurrentModelRange(),
      ...(inputText !== undefined ? { text: inputText } : {}),
    });
    state.pendingBeforeInputTextInsert = classified.intent === 'text-insert';
    const cmdKind =
      classified.command && typeof classified.command.kind === 'string'
        ? classified.command.kind
        : null;
    if (cmdKind === 'insert-data') {
      state.sawBeforeInputInsertData = true;
      state.pendingBeforeInputClipboardKind = 'insert-data';
    } else if (cmdKind === 'delete-slice') {
      state.pendingBeforeInputClipboardKind = 'delete-slice';
    } else {
      state.pendingBeforeInputClipboardKind = null;
    }
    state.pendingBeforeInputEntry = kernelTrace.push('beforeinput', {
      command: classified.command,
      commandDefinition: classified.commandDefinition,
      ...(classified.intent === 'delete' && state.activeDeleteEpochId !== null
        ? { epochId: state.activeDeleteEpochId }
        : {}),
      intent: classified.intent,
      nativeAllowed: false,
      ownership: 'model-owned',
      selectionBefore: cloneSelectionForTrace(selectionGet(editor)),
    });
  };

  const onBeforeInputBubble = (event: Event) => {
    if (!isOwned(event.target) || isInternal(event.target)) return;
    const allowed = !event.defaultPrevented;
    const wasTextInsert = state.pendingBeforeInputTextInsert;
    const clipboardKind = state.pendingBeforeInputClipboardKind;
    state.pendingBeforeInputTextInsert = false;
    state.pendingBeforeInputClipboardKind = null;
    if (state.pendingBeforeInputEntry) {
      state.pendingBeforeInputEntry.nativeAllowed = allowed;
      state.pendingBeforeInputEntry.ownership = allowed
        ? 'native-allowed'
        : 'model-owned';
      state.pendingBeforeInputEntry.selectionAfter = cloneSelectionForTrace(
        selectionGet(editor)
      );
      state.pendingBeforeInputEntry = null;
    }
    if (wasTextInsert && !state.isComposing) {
      const selBeforeRepair = cloneSelectionForTrace(selectionGet(editor));
      if (allowed) {
        state.pendingDeferredTextInsertRepair = { selBefore: selBeforeRepair };
      } else {
        state.pendingDeferredTextInsertRepair = null;
        scheduleMicrotask(() => {
          kernelTrace.push('repair', {
            command: null,
            intent: null,
            nativeAllowed: false,
            ownership: 'model-owned',
            repairPolicy: {
              kind: 'repair-caret',
              reason: 'repair-caret-after-text-insert',
            },
            selectionAfter: cloneSelectionForTrace(selectionGet(editor)),
            selectionBefore: selBeforeRepair,
            selectionChangeOrigin: 'repair-induced',
            selectionPolicy: { kind: 'preserve-model', reason: 'model-owned' },
            selectionSource: 'model-owned',
          });
        });
      }
    } else if (clipboardKind !== null && !state.isComposing) {
      const selBeforeRepair = cloneSelectionForTrace(selectionGet(editor));
      scheduleMicrotask(() => {
        kernelTrace.push('repair', {
          command: null,
          intent: null,
          nativeAllowed: false,
          ownership: 'model-owned',
          repairPolicy: {
            kind: 'repair-caret',
            reason: 'repair-caret',
          },
          selectionAfter: cloneSelectionForTrace(selectionGet(editor)),
          selectionBefore: selBeforeRepair,
          selectionChangeOrigin: 'repair-induced',
          selectionPolicy: { kind: 'preserve-model', reason: 'model-owned' },
          selectionSource: 'model-owned',
        });
      });
    }
    if (!state.isComposing && event.defaultPrevented) {
      state.nativeInputActive = false;
    }
  };

  const onCutTrace = (rawEvent: Event) => {
    if (!isOwned(rawEvent.target) || isInternal(rawEvent.target)) return;
    const selBefore = cloneSelectionForTrace(selectionGet(editor));
    state.pendingCutSelBefore = selBefore;
    crashCapsule.push({
      kind: 'cut',
      selectionBefore: readCurrentModelRange(),
    });
    state.pendingCutEntry = kernelTrace.push('cut', {
      command: { kind: 'delete-slice' },
      commandDefinition: {
        inputFamilies: ['beforeinput', 'cut'],
        kind: 'delete-slice',
        modelOwned: true,
      },
      intent: 'clipboard',
      nativeAllowed: false,
      ownership: 'model-owned',
      selectionBefore: selBefore,
    });
  };

  const onCutTraceBubble = (rawEvent: Event) => {
    if (!isOwned(rawEvent.target) || isInternal(rawEvent.target)) return;
    const entry = state.pendingCutEntry;
    const selBefore = state.pendingCutSelBefore;
    state.pendingCutEntry = null;
    state.pendingCutSelBefore = null;
    const afterSel = cloneSelectionForTrace(selectionGet(editor));
    if (entry) {
      entry.nativeAllowed = !rawEvent.defaultPrevented;
      entry.ownership = rawEvent.defaultPrevented
        ? 'model-owned'
        : 'native-allowed';
      entry.selectionAfter = afterSel;
    }
    scheduleMicrotask(() => {
      kernelTrace.push('repair', {
        command: null,
        intent: null,
        nativeAllowed: false,
        ownership: 'model-owned',
        repairPolicy: { kind: 'repair-caret', reason: 'repair-caret' },
        selectionAfter: cloneSelectionForTrace(selectionGet(editor)),
        selectionBefore: selBefore,
        selectionChangeOrigin: 'repair-induced',
        selectionPolicy: { kind: 'preserve-model', reason: 'model-owned' },
        selectionSource: 'model-owned',
      });
    });
  };

  const onInputFlag = () => {
    if (!state.isComposing) state.nativeInputActive = false;
  };

  const onInputBubble = (rawEvent: Event) => {
    if (!isOwned(rawEvent.target) || isInternal(rawEvent.target)) return;
    kernelTrace.push('input', {
      nativeAllowed: true,
      ownership: 'native-allowed',
      selectionAfter: cloneSelectionForTrace(selectionGet(editor)),
    });
    if (state.pendingDeferredTextInsertRepair && !state.isComposing) {
      const deferred = state.pendingDeferredTextInsertRepair;
      state.pendingDeferredTextInsertRepair = null;
      scheduleMicrotask(() => {
        kernelTrace.push('repair', {
          command: null,
          intent: null,
          nativeAllowed: false,
          ownership: 'model-owned',
          repairPolicy: {
            kind: 'repair-caret',
            reason: 'repair-caret-after-text-insert',
          },
          selectionAfter: cloneSelectionForTrace(selectionGet(editor)),
          selectionBefore: deferred.selBefore,
          selectionChangeOrigin: 'repair-induced',
          selectionPolicy: { kind: 'preserve-model', reason: 'model-owned' },
          selectionSource: 'model-owned',
        });
      });
    }
  };

  const onPasteTrace = (rawEvent: Event) => {
    if (!isOwned(rawEvent.target) || isInternal(rawEvent.target)) return;
    state.sawBeforeInputInsertData = false;
    const selBefore = cloneSelectionForTrace(selectionGet(editor));
    const pasteText =
      (rawEvent as ClipboardEvent).clipboardData?.getData('text/plain') ||
      undefined;
    crashCapsule.push({
      kind: 'paste',
      selectionBefore: readCurrentModelRange(),
      ...(pasteText !== undefined ? { text: pasteText } : {}),
    });
    const entry = kernelTrace.push('paste', {
      command: { kind: 'insert-data' },
      commandDefinition: {
        inputFamilies: ['beforeinput', 'paste'],
        kind: 'insert-data',
        modelOwned: true,
      },
      intent: 'insert-data',
      nativeAllowed: false,
      ownership: 'model-owned',
      selectionBefore: selBefore,
    });
    scheduleMicrotask(() => {
      const afterSel = cloneSelectionForTrace(selectionGet(editor));
      entry.nativeAllowed = !rawEvent.defaultPrevented;
      entry.ownership = rawEvent.defaultPrevented
        ? 'model-owned'
        : 'native-allowed';
      entry.selectionAfter = afterSel;
      if (!state.sawBeforeInputInsertData) {
        kernelTrace.push('beforeinput', {
          command: { kind: 'insert-data' },
          commandDefinition: {
            inputFamilies: ['beforeinput', 'paste'],
            kind: 'insert-data',
            modelOwned: true,
          },
          intent: 'clipboard',
          nativeAllowed: false,
          ownership: 'model-owned',
          selectionAfter: afterSel,
          selectionBefore: selBefore,
        });
      }
      kernelTrace.push('repair', {
        command: null,
        intent: null,
        nativeAllowed: false,
        ownership: 'model-owned',
        repairPolicy: { kind: 'repair-caret', reason: 'repair-caret' },
        selectionAfter: afterSel,
        selectionBefore: selBefore,
        selectionChangeOrigin: 'repair-induced',
        selectionPolicy: { kind: 'preserve-model', reason: 'model-owned' },
        selectionSource: 'model-owned',
      });
    });
  };

  const onDropTrace = (rawEvent: Event) => {
    if (!isOwned(rawEvent.target) || isInternal(rawEvent.target)) return;
    const dropText =
      (rawEvent as DragEvent).dataTransfer?.getData('text/plain') || undefined;
    crashCapsule.push({
      kind: 'drop',
      selectionBefore: readCurrentModelRange(),
      ...(dropText !== undefined ? { text: dropText } : {}),
    });
    const entry = kernelTrace.push('drop', {
      command: { kind: 'insert-data' },
      commandDefinition: {
        inputFamilies: ['drop'],
        kind: 'insert-data',
        modelOwned: true,
      },
      intent: 'insert-data',
      nativeAllowed: false,
      ownership: 'model-owned',
      selectionBefore: cloneSelectionForTrace(selectionGet(editor)),
    });
    scheduleMicrotask(() => {
      entry.nativeAllowed = !rawEvent.defaultPrevented;
      entry.ownership = rawEvent.defaultPrevented
        ? 'model-owned'
        : 'native-allowed';
      entry.selectionAfter = cloneSelectionForTrace(selectionGet(editor));
    });
  };

  const onSelectionChangeTrace = () => {
    const domSel = getSelectionForEditable(editable);
    if (!domSel?.anchorNode || !editable.contains(domSel.anchorNode)) return;
    if (!isOwned(domSel.anchorNode) || isInternal(domSel.anchorNode)) return;
    if (
      state.activeDeleteEpochId !== null &&
      state.recordedRepairSelChangeEpoch !== state.activeDeleteEpochId
    ) {
      state.recordedRepairSelChangeEpoch = state.activeDeleteEpochId;
      kernelTrace.push('selectionchange', {
        epochId: state.activeDeleteEpochId,
        nativeAllowed: false,
        ownership: 'model-owned',
        selectionAfter: cloneSelectionForTrace(selectionGet(editor)),
        selectionChangeOrigin: 'repair-induced',
        selectionSource: 'model-owned',
      });
      return;
    }
    kernelTrace.push('selectionchange', {
      nativeAllowed: true,
      ownership: 'native-allowed',
      selectionAfter: cloneSelectionForTrace(selectionGet(editor)),
    });
  };

  editable.addEventListener('compositionstart', onCompositionStart, true);
  editable.addEventListener('compositionend', onCompositionEnd, true);
  editable.addEventListener('focus', onFocusTrace);
  editable.addEventListener('blur', onBlurTrace);
  editable.addEventListener('keydown', onKeyDownTrace, true);
  editable.addEventListener('beforeinput', onBeforeInputFlag, true);
  editable.addEventListener('beforeinput', onBeforeInputBubble, false);
  editable.addEventListener('input', onInputFlag, true);
  editable.addEventListener('input', onInputBubble, false);
  editable.addEventListener('cut', onCutTrace, true);
  editable.addEventListener('cut', onCutTraceBubble, false);
  editable.addEventListener('paste', onPasteTrace, true);
  editable.addEventListener('drop', onDropTrace, true);
  doc.addEventListener('selectionchange', onSelectionChangeTrace);
  doc.addEventListener('wheel', onUserScrollIntent, {
    capture: true,
    passive: true,
  });
  doc.addEventListener('touchmove', onUserScrollIntent, {
    capture: true,
    passive: true,
  });
  doc.addEventListener('pointerdown', onDocPointerDown, true);

  const MutationObserverCtor = (
    globalThis as { MutationObserver?: typeof MutationObserver }
  ).MutationObserver;
  const mutationObserver =
    typeof MutationObserverCtor === 'function'
      ? new MutationObserverCtor(() => {
          if (
            state.destroyed ||
            state.repairing ||
            state.isComposing ||
            state.nativeInputActive ||
            state.repairScheduled ||
            state.skipSelectionSync
          ) {
            return;
          }
          state.repairScheduled = true;
          scheduleMicrotask(() => {
            state.repairScheduled = false;
            if (
              !state.destroyed &&
              !state.isComposing &&
              !state.nativeInputActive &&
              !state.skipSelectionSync
            ) {
              syncTextHostsAndRepair(true);
            }
          });
        })
      : null;
  mutationObserver?.observe(editable, {
    attributeFilter: ['data-editor-void'],
    attributes: true,
    characterData: true,
    childList: true,
    subtree: true,
  });

  const unsub = editor.subscribe((commit) => {
    if (state.destroyed) return;
    const tags = commit.meta?.tags;
    const isPaste =
      commit.meta?.origin === 'paste' ||
      commit.meta?.origin === 'clipboard:paste' ||
      (Array.isArray(tags) &&
        (tags.includes('paste') || tags.includes('clipboard:paste')));
    if (isPaste && commit.docChanged) {
      state.lastPasteVersion = Math.max(
        state.lastPasteVersion ?? 0,
        commit.version
      );
    }
    if (state.pendingBeforeInputEntry) {
      state.pendingBeforeInputEntry.selectionAfter = cloneSelectionForTrace(
        commit.selectionAfter ?? selectionGet(editor)
      );
    }
    if (commit.docChanged || commit.selectionChanged) {
      kernelTrace.push('commit', {
        lifecyclePhase: 'commit',
        nativeAllowed: false,
        ownership: 'model-owned',
        selectionAfter: cloneSelectionForTrace(
          commit.selectionAfter ?? selectionGet(editor)
        ),
        selectionBefore: cloneSelectionForTrace(commit.selectionBefore ?? null),
        selectionChangeOrigin:
          commit.meta?.origin === 'dom:selection'
            ? 'native-user'
            : 'programmatic-export',
        selectionSource:
          commit.meta?.origin === 'dom:selection'
            ? 'dom-current'
            : 'model-owned',
      });
      const stepKinds = commit.steps
        .map((s) => s.kind)
        .filter((k): k is NonNullable<typeof k> => typeof k === 'string');
      crashCapsule.push(
        {
          kind: 'commit',
          selectionAfter: readCurrentModelRange(),
          ...(stepKinds.length > 0 ? { stepKinds } : {}),
        },
        commit.after
      );
    }
    if (
      !state.skipSelectionSync &&
      (commit.docChanged || commit.sessionSwapped)
    ) {
      syncTextHostsAndRepair(commit.selectionChanged || commit.docChanged);
    }
    state.physicsMonitor?.onCommit(commit);
  });

  return {
    detach: () => {
      mutationObserver?.disconnect();
      editable.removeEventListener(
        'compositionstart',
        onCompositionStart,
        true
      );
      editable.removeEventListener('compositionend', onCompositionEnd, true);
      editable.removeEventListener('focus', onFocusTrace);
      editable.removeEventListener('blur', onBlurTrace);
      editable.removeEventListener('keydown', onKeyDownTrace, true);
      editable.removeEventListener('beforeinput', onBeforeInputFlag, true);
      editable.removeEventListener('beforeinput', onBeforeInputBubble, false);
      editable.removeEventListener('input', onInputFlag, true);
      editable.removeEventListener('input', onInputBubble, false);
      editable.removeEventListener('cut', onCutTrace, true);
      editable.removeEventListener('cut', onCutTraceBubble, false);
      editable.removeEventListener('paste', onPasteTrace, true);
      editable.removeEventListener('drop', onDropTrace, true);
      doc.removeEventListener('selectionchange', onSelectionChangeTrace);
      doc.removeEventListener('wheel', onUserScrollIntent, true);
      doc.removeEventListener('touchmove', onUserScrollIntent, true);
      doc.removeEventListener('pointerdown', onDocPointerDown, true);
      unsub();
    },
    takeMutationRecords: () => {
      mutationObserver?.takeRecords();
    },
  };
}
