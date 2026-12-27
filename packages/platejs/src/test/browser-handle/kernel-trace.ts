import { type Editor, selectionGet } from '../../core';
import { cloneSelectionForTrace } from './helpers';
import type { KernelTraceApi, KernelTraceOptions } from './types';

const KERNEL_TRACE_CAP = 200;

export function classifyBeforeInput(event: InputEvent): {
  readonly command: Record<string, unknown> | null;
  readonly commandDefinition: Record<string, unknown> | null;
  readonly intent: string | null;
} {
  const { inputType } = event;
  const textData =
    typeof event.data === 'string'
      ? event.data
      : (event.dataTransfer?.getData('text/plain') ?? '');
  if (inputType === 'insertText' || inputType === 'insertReplacementText') {
    return {
      command: { inputType, kind: 'insert-text', text: textData },
      commandDefinition: {
        inputFamilies: ['beforeinput'],
        kind: 'insert-text',
        modelOwned: false,
      },
      intent: 'text-insert',
    };
  }
  if (inputType === 'insertParagraph') {
    return {
      command: { kind: 'insert-break', variant: 'paragraph' },
      commandDefinition: {
        inputFamilies: ['beforeinput'],
        kind: 'insert-break',
        modelOwned: true,
      },
      intent: 'insert-break',
    };
  }
  if (inputType === 'insertLineBreak') {
    return {
      command: { kind: 'insert-break', variant: 'soft' },
      commandDefinition: {
        inputFamilies: ['beforeinput'],
        kind: 'insert-break',
        modelOwned: true,
      },
      intent: 'insert-break',
    };
  }
  if (
    inputType === 'deleteContentBackward' ||
    inputType === 'deleteContentForward' ||
    inputType === 'deleteWordBackward' ||
    inputType === 'deleteWordForward' ||
    inputType === 'deleteSoftLineBackward' ||
    inputType === 'deleteHardLineBackward' ||
    inputType === 'deleteSoftLineForward' ||
    inputType === 'deleteHardLineForward'
  ) {
    const direction = inputType.endsWith('Forward') ? 'forward' : 'backward';
    const unit = inputType.includes('Word')
      ? 'word'
      : inputType.includes('Line')
        ? 'line'
        : undefined;
    return {
      command: {
        direction,
        kind: 'delete',
        ...(unit ? { unit } : {}),
      },
      commandDefinition: {
        inputFamilies: ['beforeinput'],
        kind: 'delete',
        modelOwned: true,
      },
      intent: 'delete',
    };
  }
  if (inputType === 'deleteByCut') {
    return {
      command: { kind: 'delete-slice' },
      commandDefinition: {
        inputFamilies: ['beforeinput', 'cut'],
        kind: 'delete-slice',
        modelOwned: true,
      },
      intent: 'clipboard',
    };
  }
  if (inputType === 'insertFromPaste') {
    return {
      command: { kind: 'insert-data' },
      commandDefinition: {
        inputFamilies: ['beforeinput', 'paste'],
        kind: 'insert-data',
        modelOwned: true,
      },
      intent: 'clipboard',
    };
  }
  if (inputType === 'historyUndo' || inputType === 'historyRedo') {
    return {
      command: {
        direction: inputType === 'historyRedo' ? 'redo' : 'undo',
        kind: 'history',
      },
      commandDefinition: {
        inputFamilies: ['beforeinput'],
        kind: 'history',
        modelOwned: true,
      },
      intent: 'history',
    };
  }
  return {
    command: null,
    commandDefinition: null,
    intent: inputType.includes('Composition') ? 'composition' : null,
  };
}

export function createKernelTrace(
  editor: Editor,
  root: string | undefined,
  isComposing: () => boolean
): KernelTraceApi {
  const kernelTrace: Array<Record<string, unknown>> = [];
  let nextFrameId = 0;

  return {
    clear: () => {
      kernelTrace.length = 0;
    },
    get: () => [...kernelTrace],
    push: (
      eventFamily: string,
      opts: KernelTraceOptions = {}
    ): Record<string, unknown> => {
      nextFrameId += 1;
      const frameId = nextFrameId;
      const curSel = cloneSelectionForTrace(selectionGet(editor));
      const selBefore =
        opts.selectionBefore !== undefined ? opts.selectionBefore : curSel;
      const selAfter =
        opts.selectionAfter !== undefined ? opts.selectionAfter : curSel;
      const epochId = opts.epochId ?? editor.getSession().epoch;
      const composing = isComposing();
      const stateBefore =
        opts.stateBefore ?? (composing ? 'composition' : 'idle');
      const stateAfter =
        opts.stateAfter ?? (composing ? 'composition' : 'idle');
      const targetOwner = opts.targetOwner ?? 'editor';
      const entry: Record<string, unknown> = {
        command: opts.command ?? null,
        commandDefinition: opts.commandDefinition ?? null,
        epochId,
        eventFamily,
        frame: {
          active: false,
          commitEpoch: epochId,
          eventFamily,
          focusOwner: targetOwner,
          id: frameId,
          inputIntent: opts.intent ?? null,
          lifecyclePhase: opts.lifecyclePhase ?? 'event',
          modelSelectionBefore: selBefore,
          root: root ?? 'main',
          selectionSource: opts.selectionSource ?? 'dom-current',
          startedAt: Date.now(),
          targetOwner,
          viewEpoch: epochId,
        },
        frameId,
        intent: opts.intent ?? null,
        movement: opts.movement ?? null,
        nativeAllowed: opts.nativeAllowed ?? false,
        ownership: opts.ownership ?? 'model-owned',
        repair: null,
        repairPolicy: opts.repairPolicy ?? {
          kind: 'none',
          reason: 'not-requested',
        },
        selectionAfter: selAfter,
        selectionBefore: selBefore,
        selectionChangeOrigin: opts.selectionChangeOrigin ?? 'native-user',
        selectionPolicy: opts.selectionPolicy ?? {
          kind: 'none',
          reason: 'not-requested',
        },
        selectionSource: opts.selectionSource ?? 'dom-current',
        stateAfter,
        stateBefore,
        targetOwner,
        transition: { allowed: true, reason: null },
      };
      if (kernelTrace.length >= KERNEL_TRACE_CAP) {
        kernelTrace.shift();
      }
      kernelTrace.push(entry);
      return entry;
    },
  };
}
