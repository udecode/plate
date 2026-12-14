import type { Range, Selection } from 'platejs';

export type AtLeastOne<T extends object> = {
  [K in keyof T]-?: Required<Pick<T, K>> & Partial<Omit<T, K>>;
}[keyof T];

/** High-level kernel trace event family. */
export type BrowserKernelEventFamily =
  | 'beforeinput'
  | 'blur'
  | 'click'
  | 'compositionend'
  | 'compositionstart'
  | 'compositionupdate'
  | 'copy'
  | 'cut'
  | 'dragend'
  | 'dragover'
  | 'dragstart'
  | 'drop'
  | 'focus'
  | 'input'
  | 'keydown'
  | 'mousedown'
  | 'paste'
  | 'repair'
  | 'selectionchange';

/** Kernel state label captured in trace entries. */
export type BrowserKernelState =
  | 'app-owned'
  | 'clipboard'
  | 'composition'
  | 'dom-selection'
  | 'dragging'
  | 'idle'
  | 'internal-control'
  | 'model-owned'
  | 'viewport-backed'
  | 'repairing';

/** Owner classification for the current browser editing target. */
export type BrowserKernelTargetOwner =
  | 'app-owned'
  | 'editor'
  | 'internal-control'
  | 'outside-editor'
  | 'viewport'
  | 'unknown';

/** Model/native ownership classification for a kernel event. */
export type BrowserKernelOwnership =
  | 'app-owned'
  | 'deferred'
  | 'model-owned'
  | 'native-allowed'
  | 'native-denied'
  | 'no-op';

/** Source that produced the selection observed by the kernel trace. */
export type BrowserKernelSelectionSource =
  | 'app-owned'
  | 'composition-owned'
  | 'dom-current'
  | 'internal-control'
  | 'model-owned'
  | 'viewport-backed'
  | 'unknown';

/** Input intent classified by the editable browser kernel. */
export type BrowserKernelInputIntent =
  | 'clipboard'
  | 'composition'
  | 'delete'
  | 'history'
  | 'insert-break'
  | 'internal-control'
  | 'model-selection-move'
  | 'native-selection-move'
  | 'viewport-selection'
  | 'text-insert';

/** Origin of a selection change captured by the kernel trace. */
export type BrowserKernelSelectionChangeOrigin =
  | 'browser-handle'
  | 'native-user'
  | 'programmatic-export'
  | 'repair-induced'
  | 'unknown';

/** Editing command observed by the browser kernel trace. */
export type BrowserKernelCommand =
  | {
      direction: 'backward' | 'forward';
      kind: 'delete';
      unit?: 'block' | 'line' | 'word';
    }
  | { kind: 'delete-both'; unit: 'line' }
  | {
      direction?: 'backward' | 'forward';
      kind: 'delete-slice';
      selection?: Range | Selection;
    }
  | { direction: 'redo' | 'undo'; kind: 'history' }
  | { kind: 'insert-break'; variant: 'open-line' | 'paragraph' | 'soft' }
  | { data?: unknown; kind: 'insert-data' }
  | { inputType?: string; kind: 'insert-text'; text: string }
  | { kind: 'transpose-character' }
  | {
      axis: 'document' | 'horizontal' | 'line' | 'word';
      extend?: boolean;
      kind: 'move-selection';
      reverse?: boolean;
    }
  | { kind: 'select'; selection: Range }
  | { kind: 'select-all' };

/** Static command metadata captured beside a kernel trace command. */
export type BrowserKernelCommandDefinition = Readonly<{
  inputFamilies: readonly BrowserKernelEventFamily[];
  kind: BrowserKernelCommand['kind'];
  modelOwned: boolean;
}>;

/** Ownership trace for keyboard or pointer movement through the editor. */
export type BrowserKernelMovementOwnershipTrace = {
  axis: 'document' | 'horizontal' | 'line' | 'unknown' | 'vertical' | 'word';
  extend: boolean;
  key: string;
  ownership: Extract<BrowserKernelOwnership, 'model-owned' | 'native-allowed'>;
  reason:
    | 'model-document-boundary'
    | 'model-horizontal-inline-void'
    | 'model-line-browser'
    | 'model-word-boundary'
    | 'native-selection-key'
    | 'native-vertical-layout';
  reverse: boolean | null;
};

/** Selection policy attached to a kernel transition. */
export type BrowserKernelSelectionPolicy = {
  kind:
    | 'clear'
    | 'export-model'
    | 'import-dom'
    | 'none'
    | 'viewport'
    | 'preserve-model';
  reason:
    | 'internal-control'
    | 'model-owned'
    | 'native-selection'
    | 'not-requested'
    | 'viewport-backed'
    | 'selection-clear'
    | 'unknown-selection';
};

/** Repair policy attached to a kernel transition. */
export type BrowserKernelRepairPolicy = {
  kind:
    | 'force-render'
    | 'none'
    | 'repair-caret'
    | 'repair-text'
    | 'sync-selection';
  reason:
    | 'force-render'
    | 'not-requested'
    | 'repair-caret'
    | 'repair-caret-after-text-insert'
    | 'repair-text'
    | 'sync-selection';
};

/** State transition recorded by the browser kernel trace. */
export type BrowserKernelTransition = {
  allowed: boolean;
  reason: string | null;
};

/** Repair request emitted while handling a kernel event frame. */
export type BrowserKernelRepairRequest =
  | {
      focus?: boolean;
      forceRender?: boolean;
      kind: 'force-render';
      selectionSourceTransition?: BrowserKernelSelectionSourceTransition;
    }
  | {
      focus?: boolean;
      forceRender?: boolean;
      kind: 'sync-selection';
      selectionSourceTransition?: BrowserKernelSelectionSourceTransition;
      syncDOMSelection?: boolean;
    }
  | {
      focus?: boolean;
      forceRender?: boolean;
      kind: 'repair-caret' | 'repair-caret-after-text-insert';
      selectionSourceTransition?: BrowserKernelSelectionSourceTransition;
    }
  | { kind: 'none' | 'skip-dom-sync' };

/** Selection-source transition attached to a kernel repair request. */
export type BrowserKernelSelectionSourceTransition = {
  preferModelSelection: boolean;
  reason:
    | 'internal-control'
    | 'model-command'
    | 'native-selection-move'
    | 'projection-refresh'
    | 'repair-induced'
    | 'unknown-selection';
  selectionSource: BrowserKernelSelectionSource;
};

/** Native event frame and derived editor evidence. */
export type BrowserKernelEventFrame = {
  active: boolean;
  commitEpoch: number | null;
  eventFamily: BrowserKernelEventFamily;
  focusOwner: BrowserKernelTargetOwner;
  id: number;
  inputIntent: BrowserKernelInputIntent | null;
  lifecyclePhase: 'commit' | 'event' | 'external' | 'layout-effect';
  modelSelectionBefore: Selection;
  root: string;
  selectionSource: BrowserKernelSelectionSource;
  startedAt: number;
  targetOwner: BrowserKernelTargetOwner;
  viewEpoch: number | null;
};

/** Kernel trace entry used by browser behavior assertions. */
export type BrowserKernelTraceEntry = {
  command: BrowserKernelCommand | null;
  commandDefinition: BrowserKernelCommandDefinition | null;
  epochId: number | null;
  eventFamily: BrowserKernelEventFamily;
  frame: BrowserKernelEventFrame | null;
  frameId: number | null;
  intent: BrowserKernelInputIntent | null;
  movement: BrowserKernelMovementOwnershipTrace | null;
  nativeAllowed: boolean;
  ownership: BrowserKernelOwnership;
  repair: BrowserKernelRepairRequest | null;
  repairPolicy: BrowserKernelRepairPolicy;
  selectionChangeOrigin: BrowserKernelSelectionChangeOrigin;
  selectionAfter: Selection;
  selectionBefore: Selection;
  selectionPolicy: BrowserKernelSelectionPolicy;
  selectionSource: BrowserKernelSelectionSource;
  stateAfter: BrowserKernelState;
  stateBefore: BrowserKernelState;
  targetOwner: BrowserKernelTargetOwner;
  transition: BrowserKernelTransition;
};

/** Expected kernel trace properties for one assertion. */
export type BrowserKernelTraceExpectation = AtLeastOne<{
  commandKind?: BrowserKernelCommand['kind'] | null;
  eventFamily?: BrowserKernelEventFamily;
  movement?: Partial<BrowserKernelMovementOwnershipTrace> | null;
  ownership?: BrowserKernelOwnership;
  repairPolicy?: AtLeastOne<BrowserKernelRepairPolicy>;
  selectionChangeOrigin?: BrowserKernelSelectionChangeOrigin;
  selectionPolicy?: AtLeastOne<BrowserKernelSelectionPolicy>;
  selectionSource?: BrowserKernelSelectionSource;
  stateAfter?: BrowserKernelState;
  stateBefore?: BrowserKernelState;
  targetOwner?: BrowserKernelTargetOwner;
  transition?: AtLeastOne<BrowserKernelTransition>;
}>;

/** Illegal kernel transition reported by kernel trace validation. */
export type BrowserIllegalKernelTransition = {
  label: string;
  reason: string | null;
  stepIndex: number | null;
};
