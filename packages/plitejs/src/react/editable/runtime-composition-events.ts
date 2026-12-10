import type { CompositionEvent } from 'react';

import type { NodeKey } from '../..';
import type { PliteDecorationStore } from '../decoration-context';
import {
  flushCompositionRender,
  grantCompositionLease,
  protectLateCompositionHost,
  reenterCompositionLine,
  settleCompositionLeaseAndFlushRender,
  settleCompositionLease,
} from './composition-lease';
import {
  applyEditableCompositionEnd,
  applyEditableCompositionStart,
  applyEditableCompositionUpdate,
  type EditableCompositionLeaseBinding,
} from './composition-state';
import type { EditableDOMRuntime } from './editable-dom-runtime';
import { prepareEditableCompositionKernel } from './editing-kernel';
import { recordEditableInputIntent } from './input-state';
import type { EditableKernelTraceRuntime } from './runtime-kernel-trace';

type CompositionHandler = (
  event: CompositionEvent<HTMLDivElement>
) => boolean | void;

export const createEditableCompositionLease = (
  runtime: EditableDOMRuntime,
  rebuildLine: (lineKey: NodeKey) => void,
  getProps: () => {
    decorationStore: PliteDecorationStore | null;
    selectorContext: { invalidate: (nodeKeys: readonly NodeKey[]) => void };
  }
): EditableCompositionLeaseBinding => {
  const { editor } = runtime;
  const getInvalidate = () => (nodeKeys?: readonly NodeKey[]) =>
    getProps().selectorContext.invalidate(nodeKeys ?? []);
  const settleInput = () => ({
    decorations: getProps().decorationStore,
    editor,
    lease: runtime.compositionLease,
    rebuild: rebuildLine,
    root: runtime.rootElement,
  });

  return {
    capturePostDeletionHost: (selection) => {
      const root = runtime.rootElement;

      if (root) {
        grantCompositionLease({
          editor,
          lease: runtime.compositionLease,
          preserveCoveredBlockKeys: true,
          refresh: getInvalidate(),
          root,
          selection,
        });
      }
    },
    flushRender: flushCompositionRender,
    rebuildLine,
    grant: (selection) => {
      const root = runtime.rootElement;

      if (root) {
        grantCompositionLease({
          editor,
          lease: runtime.compositionLease,
          refresh: getInvalidate(),
          root,
          selection,
        });
      }
    },
    protectLateHost: (selection, target) => {
      const root = runtime.rootElement;

      if (root) {
        protectLateCompositionHost({
          editor,
          lease: runtime.compositionLease,
          root,
          selection,
          target,
        });
      }
    },
    reenterLine: () => reenterCompositionLine(settleInput()),
    settleAndFlushRender: () =>
      settleCompositionLeaseAndFlushRender(settleInput()),
    settle: () => {
      runtime.runOwnedDOMMutation('composition', () => {
        settleCompositionLease(settleInput());
      });
    },
  };
};

export const createRuntimeCompositionEvents = (
  runtime: EditableDOMRuntime,
  lease: EditableCompositionLeaseBinding,
  repair: { requestModelSelectionExportAfterRender: () => void },
  trace: EditableKernelTraceRuntime,
  getProps: () => {
    callbacks: {
      onCompositionEnd?: CompositionHandler;
      onCompositionStart?: CompositionHandler;
      onCompositionUpdate?: CompositionHandler;
    };
    readOnly: boolean;
  }
) => {
  const { editor, inputController, setComposing } = runtime;
  const { requestModelSelectionExportAfterRender } = repair;
  const getCallbacks = () => getProps().callbacks;
  const getReadOnly = () => getProps().readOnly;
  const handleCompositionEnd = (event: CompositionEvent<HTMLDivElement>) => {
    const decision = prepareEditableCompositionKernel({
      editor,
      event,
      inputController,
    });
    recordEditableInputIntent(inputController, decision.intent);
    trace.recordKernelEventTrace(
      'compositionend',
      decision.intent,
      event.target,
      decision.ownership
    );
    if (decision.internalTarget) return;
    runtime.runOwnedDOMMutation('composition', () => {
      applyEditableCompositionEnd({
        editor,
        event,
        inputController,
        lease,
        onCompositionEnd: getCallbacks().onCompositionEnd,
        readOnly: getReadOnly(),
        requestModelSelectionExportAfterRender,
        runOwnedDOMMutation: (callback) => {
          runtime.runOwnedDOMMutation('composition', callback);
        },
        scheduleTask: runtime.domPhaseScheduler.schedule,
        setComposing,
      });
    });
  };

  const handleCompositionStart = (event: CompositionEvent<HTMLDivElement>) => {
    const decision = prepareEditableCompositionKernel({
      editor,
      event,
      inputController,
    });
    if (decision.intent !== 'composition') {
      recordEditableInputIntent(inputController, decision.intent);
    }
    trace.recordKernelEventTrace(
      'compositionstart',
      decision.intent,
      event.target,
      decision.ownership
    );
    if (decision.internalTarget) return;
    runtime.runOwnedDOMMutation('composition', () => {
      applyEditableCompositionStart({
        editor,
        event,
        inputController,
        lease,
        onCompositionStart: getCallbacks().onCompositionStart,
        readOnly: getReadOnly(),
        setComposing,
      });
    });
  };

  const handleCompositionUpdate = (event: CompositionEvent<HTMLDivElement>) => {
    const decision = prepareEditableCompositionKernel({
      editor,
      event,
      inputController,
    });
    if (decision.intent !== 'composition') {
      recordEditableInputIntent(inputController, decision.intent);
    }
    trace.recordKernelEventTrace(
      'compositionupdate',
      decision.intent,
      event.target,
      decision.ownership
    );
    if (decision.internalTarget) return;
    runtime.runOwnedDOMMutation('composition', () => {
      applyEditableCompositionUpdate({
        editor,
        event,
        inputController,
        lease,
        onCompositionUpdate: getCallbacks().onCompositionUpdate,
        readOnly: getReadOnly(),
        setComposing,
      });
    });
  };

  return {
    onCompositionEnd: handleCompositionEnd,
    onCompositionStart: handleCompositionStart,
    onCompositionUpdate: handleCompositionUpdate,
  };
};
