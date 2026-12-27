import type {
  Descendant,
  NodeKey,
  Path,
  Point,
  Range,
  RangeAnchorHandle,
  Selection,
} from '../../core';
import type { MountInspection } from '../../dom/types';
import type {
  CrashCapsuleOptions,
  CrashCapsuleV1,
  createCrashCapsuleRecorder,
} from '../crash-capsule';
import type {
  createPhysicsMonitor,
  PhysicsCheckOptions,
  PhysicsCheckReport,
  PhysicsViolation,
} from '../physics';

/** Property key for the handle on an inspected editable element. */
export const BROWSER_HANDLE_KEY = '__EDITOR_BROWSER_HANDLE__';

/** Typed handle attached to an inspected editable element under `BROWSER_HANDLE_KEY`. */
export interface BrowserHandle {
  readonly applyChange: (
    change: unknown,
    policy?: {
      readonly skipSelectionSync?: boolean;
      readonly tags?: string | readonly string[];
    }
  ) => void;
  readonly applyValueChange: (
    value: {
      readonly children?: readonly Descendant[];
      readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
    },
    policy?: { readonly tags?: string | readonly string[] }
  ) => void;
  readonly checkPhysics: (options?: PhysicsCheckOptions) => PhysicsCheckReport;
  readonly clearCrashCapsule: () => void;
  readonly clearPhysicsViolations: () => void;
  readonly deleteBackward: () => void;
  readonly deleteForward: () => void;
  readonly deleteSlice: () => void;
  readonly exportCrashCapsule: (
    options?: CrashCapsuleOptions
  ) => CrashCapsuleV1;
  readonly flush: () => void;
  readonly getBlockTexts: () => string[];
  readonly getDOMSelection: () => Range | null;
  readonly getElementByPath: (path: Path) => HTMLElement | null;
  readonly getModelSelection: () => Selection | null;
  readonly getNodeKey: (path: Path) => NodeKey | null;
  readonly getPhysicsViolations: () => PhysicsViolation[];
  readonly getSelection: () =>
    | (Selection & {
        readonly anchor: Point;
        readonly focus: Point;
        readonly root?: string;
      })
    | null;
  readonly getText: () => string;
  readonly getValue: () => {
    readonly children: readonly any[];
    readonly roots?: Readonly<Record<string, readonly any[]>>;
    readonly [key: string]: unknown;
  };
  readonly importDOMSelection: () => unknown;
  readonly insertBreak: () => void;
  readonly insertData: (payload: {
    readonly fragment?: string | null;
    readonly html?: string | null;
    readonly text?: string | null;
  }) => void;
  readonly insertText: (text: string) => void;
  readonly redo: () => void;
  readonly selectAll: () => void;
  readonly selectRange: (selection: Range) => void;
  /** Updates model selection without focusing the editable element. */
  readonly setModelSelection: (
    selection: Selection | null,
    policy?: {
      readonly skipSelectionSync?: boolean;
      readonly tags?: string | readonly string[];
    }
  ) => void;
  readonly setNativeDOMSelection: (selection: Range) => boolean;
  readonly undo: () => void;
  readonly waitForIdle: () => Promise<void>;
  readonly [key: string]: unknown;
}

/** HTML element augmented with an optional attached Plate browser handle. */
export type PliteBrowserHandleElement = HTMLElement & {
  readonly [BROWSER_HANDLE_KEY]?: BrowserHandle;
};

export interface KernelTraceOptions {
  readonly command?: Record<string, unknown> | null;
  readonly commandDefinition?: Record<string, unknown> | null;
  readonly epochId?: number;
  readonly intent?: string | null;
  readonly lifecyclePhase?: 'commit' | 'event' | 'external' | 'layout-effect';
  readonly movement?: Record<string, unknown> | null;
  readonly nativeAllowed?: boolean;
  readonly ownership?: string;
  readonly repairPolicy?: {
    readonly kind: string;
    readonly reason: string;
  };
  readonly selectionAfter?: Selection | null;
  readonly selectionBefore?: Selection | null;
  readonly selectionChangeOrigin?: string;
  readonly selectionPolicy?: {
    readonly kind: string;
    readonly reason: string;
  };
  readonly selectionSource?: string;
  readonly stateAfter?: string;
  readonly stateBefore?: string;
  readonly targetOwner?: string;
}

export interface KernelTraceApi {
  readonly clear: () => void;
  readonly get: () => Array<Record<string, unknown>>;
  readonly push: (
    eventFamily: string,
    opts?: KernelTraceOptions
  ) => Record<string, unknown>;
}

export interface BrowserHandleState {
  activeDeleteEpochId: number | null;
  destroyed: boolean;
  isComposing: boolean;
  lastPasteVersion: number | null;
  nativeInputActive: boolean;
  nextAnchorId: number;
  nextEditEpochId: number;
  pendingBeforeInputClipboardKind: 'delete-slice' | 'insert-data' | null;
  pendingBeforeInputEntry: Record<string, unknown> | null;
  pendingBeforeInputTextInsert: boolean;
  pendingCutEntry: Record<string, unknown> | null;
  pendingCutSelBefore: Selection | null;
  pendingDeferredTextInsertRepair: {
    readonly selBefore: Selection | null;
  } | null;
  physicsMonitor: ReturnType<typeof createPhysicsMonitor> | null;
  readonly rangeAnchors: Map<string, RangeAnchorHandle>;
  recordedRepairSelChangeEpoch: number | null;
  repairScheduled: boolean;
  repairing: boolean;
  sawBeforeInputInsertData: boolean;
  skipSelectionSync: boolean;
}

export interface BrowserHandleContext {
  readonly crashCapsule: ReturnType<typeof createCrashCapsuleRecorder>;
  readonly doc: Document;
  readonly getBlock: (idx: number) => Descendant | null;
  readonly kernelTrace: KernelTraceApi;
  readonly options: MountInspection;
  readonly readCurrentModelRange: () => Range | null;
  readonly resolveDOMSelectionRange: () => Range | null;
  readonly scheduleMicrotask: (fn: () => void) => void;
  readonly state: BrowserHandleState;
  readonly syncTextHostsAndRepair: (restoreSelection: boolean) => void;
  readonly takeMutationRecords: () => void;
}
