export {
  BROWSER_HANDLE_KEY,
  type BrowserHandle,
  browserHandle,
  type PliteBrowserHandleElement,
} from '../../testing/browser-handle';
export {
  CRASH_CAPSULE_CAPACITY,
  type CrashCapsuleEvent,
  type CrashCapsuleEventKind,
  type CrashCapsuleModifier,
  type CrashCapsuleOptions,
  type CrashCapsuleV1,
  redactDocumentValue,
  redactUnicodeClasses,
} from '../../testing/crash-capsule';
export { mockDOMHost } from '../../testing/mock-dom-host';
export {
  PHYSICS_CHECK_IDS,
  type PhysicsCaretGeometry,
  type PhysicsCheckId,
  type PhysicsCheckOptions,
  type PhysicsCheckReport,
  type PhysicsViolation,
} from '../../testing/physics';
export * from './fixtures';

export * from './sim';
