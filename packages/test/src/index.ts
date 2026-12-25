import { type Editor, createEditor } from 'platejs';
import type { TestEditorFixture } from 'platejs/testing';

export {
  createEditorArbitrary,
  type EditorArbitrary,
  type EditorArbitraryOptions,
  type EditorArbitraryPropertyContext,
} from './arbitrary';

export {
  BROWSER_HANDLE_KEY,
  type BrowserHandle,
  browserHandle,
  CRASH_CAPSULE_CAPACITY,
  type CrashCapsuleEvent,
  type CrashCapsuleEventKind,
  type CrashCapsuleModifier,
  type CrashCapsuleOptions,
  type CrashCapsuleV1,
  createDataTransfer,
  createHyperscript,
  elements,
  hjsx,
  jsx,
  jsxt,
  PHYSICS_CHECK_IDS,
  type PhysicsCaretGeometry,
  type PhysicsCheckId,
  type PhysicsCheckOptions,
  type PhysicsCheckReport,
  type PhysicsViolation,
  type PliteBrowserHandleElement,
  projectTestSelectionRange,
  redactDocumentValue,
  redactUnicodeClasses,
  type TestEditor,
  type TestEditorFixture,
  voidChildren,
} from 'platejs/testing';

export { runKernelLaws } from './laws/kernel-laws';
export {
  createEditorInteractionFsmSpec,
  type EditorInteractionFsmAction,
  type EditorInteractionFsmState,
  runBoundedStateMachineBfs,
  type StateMachineBfsReport,
  type StateMachineCounterexample,
  type StateMachineInvariant,
  type StateMachineSpec,
} from './laws/state-machine-bfs';
export {
  ALL_KERNEL_LAWS,
  type KernelLawActionKind,
  type KernelLawId,
  type KernelLawReport,
  type KernelLawRunOptions,
  type KernelLawStats,
  type KernelLawStatus,
  type KernelLawViolation,
  type LawException,
} from './laws/engine';

/**
 * Create a headless Plate editor initialized from a hyperscript test fixture.
 */
export const createEditorFromFixture = (fixture: TestEditorFixture): Editor =>
  createEditor({
    initialSelection: fixture.selection,
    ...(fixture.children.length > 0 ? { initialValue: fixture.children } : {}),
  });
