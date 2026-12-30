import type { DocumentJSON, NodeJSON, NodeKey, Selection } from '../../core';
import type { CrashCapsuleOptions, CrashCapsuleV1 } from '../crash-capsule';
import type { TestPath, TestRange } from '../hyperscript-core';
import type {
  PhysicsCheckOptions,
  PhysicsCheckReport,
  PhysicsViolation,
} from '../physics';

/** Property key for the handle on an inspected editable element. */
export const BROWSER_HANDLE_KEY = '__EDITOR_BROWSER_HANDLE__';

/** Typed handle attached to an inspected editable element under `BROWSER_HANDLE_KEY`. */
export interface BrowserHandle {
  readonly applyValueChange: (
    value: {
      readonly children?: readonly NodeJSON[];
      readonly roots?: Readonly<Record<string, readonly NodeJSON[]>>;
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
  readonly getDOMSelection: () => TestRange | null;
  readonly getElementByPath: (path: TestPath) => HTMLElement | null;
  readonly getModelSelection: () => Selection | null;
  readonly getNodeKey: (path: TestPath) => NodeKey | null;
  readonly getPhysicsViolations: () => PhysicsViolation[];
  readonly getSelection: () => TestRange | null;
  readonly getText: () => string;
  readonly getValue: () => DocumentJSON;
  readonly insertBreak: () => void;
  readonly insertText: (text: string) => void;
  readonly redo: () => void;
  readonly selectAll: () => void;
  readonly selectRange: (selection: TestRange) => void;
  /** Updates model selection without focusing the editable element. */
  readonly setModelSelection: (
    selection: Selection | null,
    policy?: { readonly tags?: string | readonly string[] }
  ) => void;
  readonly undo: () => void;
  readonly waitForIdle: () => Promise<void>;
  readonly [key: string]: unknown;
}

/** HTML element augmented with an optional attached Plate browser handle. */
export type BrowserHandleElement = HTMLElement & {
  readonly [BROWSER_HANDLE_KEY]?: BrowserHandle;
};
