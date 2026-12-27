import {
  createPortToken,
  type Editor,
  type ElementNode,
  type Location,
  type NodeKey,
  type NodeSelection,
  type Path,
  type Point,
  type PortToken,
  type Range,
  type Selection,
  selectionGet,
  type Step,
  type Transaction,
  valueGet,
} from '../../core';
import { getRawDocumentValue as rawValue } from '../../core/commit-pipeline';
import { getTxScope } from '../../core/scope-coords';
import { getTxDraft, TX_SURFACE_EDITOR } from '../../core/tx-internal';

const isLockEditor = (target: Editor | Transaction): target is Editor =>
  'tx' in target && typeof target.tx === 'function';

export const resolveLockTarget = (
  target: Editor | Transaction
): { readonly editor: Editor; readonly tx?: Transaction } => {
  if (isLockEditor(target)) return { editor: target };
  const editor =
    getTxScope(target)?.txEditor ??
    (target as unknown as Record<symbol, Editor | undefined>)[
      TX_SURFACE_EDITOR
    ] ??
    (getTxDraft(target)?.params.editor as Editor | undefined);
  if (!editor) {
    throw new Error('Transaction is not bound to an editor.');
  }
  return { editor, tx: target };
};

/** Document location specifier accepted when querying or toggling block locks. */
export type LockLocation =
  | Location
  | NodeKey
  | NodeSelection
  | Path
  | Point
  | Range
  | Selection
  | string
  | null;

/** Read API exposed by the lock plugin to inspect locked paths and refusals. */
export type LockApi = Readonly<{
  containsLocked: (
    at?: LockLocation | ReadonlyArray<NodeKey | string>
  ) => boolean;
  isLocked: (at?: LockLocation) => boolean;
  isOwnLocked: (at?: LockLocation) => boolean;
  isPathLocked: (path: Path, root?: string) => boolean;
  isRangeLocked: (range: Range, root?: string) => boolean;
  subscribeRefusals: (listener: (refusal: LockRefusal) => void) => () => void;
}>;

/** Options targeting a specific document location for a lock command. */
export type LockTargetOptions = Readonly<{
  at?: LockLocation;
}>;

/** Refusal payload describing why a write was blocked by a lock. */
export type LockRefusal = Readonly<{
  blockingKeys?: readonly string[];
  path?: Path;
  reason: 'block-locked' | (string & {});
  root?: string;
}>;

/** Event emitted when a transaction is refused due to a locked target. */
export interface LockRefusalEvent {
  readonly blockingKeys?: readonly string[];
  readonly path?: Path;
  readonly reason: string;
  readonly root?: string;
}

/** Tracked locked path entry paired with its optional document root. */
export interface LockedPathEntry {
  path: Path;
  readonly root?: string;
}

/** Session state held by the lock capability for paths, roots, and listeners. */
export interface LockState {
  activeTx: Transaction | null;
  readonly lockedEntries: LockedPathEntry[];
  readonly lockedPaths: Path[];
  readonly lockedRoots: Set<string>;
  readonly refusalListeners: Set<(event: LockRefusalEvent) => void>;
}

/** Unique capability symbol identifying the lock enforcement slot. */
export const LOCK_CAPABILITY_ID = Symbol.for('platejs.vnext.lock');

/** Controller port for imperatively locking paths, roots, and observing refusals. */
export interface LockController {
  readonly lockPath: (path: Path, root?: string) => void;
  readonly lockRoot: (root: string) => void;
  readonly onRefusal: (
    listener: (event: LockRefusalEvent) => void
  ) => () => void;
  readonly unlockPath: (path: Path, root?: string) => void;
  readonly unlockRoot: (root: string) => void;
}

/** Configuration options for the block, path, and root lock plugin. */
export interface LockPluginOptions {
  readonly initialLockedPaths?: readonly Path[];
  readonly initialLockedRoots?: readonly string[];
}

export interface PendingTransientUnlock {
  readonly paths: readonly Path[];
  readonly root?: string;
}

export const LOCK_WRITE_EXEMPTION_TAG = Symbol.for(
  'platejs.vnext.lock.writeExemption'
);
export const LOCK_WRITE_EXEMPTION_CONTRIBUTION_ID = 'lock.writeExemption';

export interface LockWriteExemptionSpec {
  readonly [LOCK_WRITE_EXEMPTION_TAG]?: true;
  readonly allow?: (ctx: {
    readonly editor?: Editor;
    readonly element: ElementNode;
    readonly modifications: Readonly<Record<string, unknown>>;
    readonly path: Path;
    readonly root?: string;
  }) => boolean;
  readonly id: string;
  readonly properties?: readonly string[];
}

interface LockInternalPortApi {
  readonly read: (editor: Editor) => Pick<LockApi, 'isLocked' | 'isOwnLocked'>;
  readonly api: LockController;
  readonly authorizeUnlockStep: (step: Step, dryRun: boolean) => void;
  readonly clearLiveUnlockTransient: () => void;
  readonly revokeLiveUnlockStep: (step: Step) => void;
  readonly setExemptions: (
    exemptions: readonly LockWriteExemptionSpec[]
  ) => void;
  readonly setLiveUnlockTransient: (pending: PendingTransientUnlock) => void;
  readonly state: LockState;
}

export const LOCK_INTERNAL_PORT =
  /*#__PURE__*/
  createPortToken<LockInternalPortApi>('lock.internal');

export const LOCK_REFUSAL_PORT: PortToken<
  (
    listener: (event: {
      readonly path?: readonly number[];
      readonly reason?: string;
    }) => void
  ) => () => void
> =
  /*#__PURE__*/
  Object.freeze({
    description: 'lock.onRefusal',
    id:
      /*#__PURE__*/
      Symbol.for('platejs.port.lock.onRefusal'),
  });

export function getLockInstance(
  editor: Editor
): LockInternalPortApi | undefined {
  return editor.getPort(LOCK_INTERNAL_PORT);
}

export function draftOf(editor: Editor) {
  return getLockInstance(editor)?.state.activeTx;
}

export function getRawDocumentValue(editor: Editor) {
  return draftOf(editor)?.getValue() ?? rawValue(editor);
}

export function getVisibleValue(editor: Editor) {
  const tx = draftOf(editor);
  return tx?.steps.length ? tx.getValue() : valueGet(editor);
}

export function currentSelection(editor: Editor) {
  const tx = draftOf(editor);
  return tx ? tx.selection() : selectionGet(editor);
}

export function isEditorReadOnly(editor: Editor): boolean {
  return Boolean(editor?.state.readOnly);
}

export function notifyRefusal(state: LockState, event: LockRefusalEvent) {
  for (const listener of state.refusalListeners) {
    try {
      listener(event);
    } catch {
      /* Listener failures cannot change the admission decision. */
    }
  }
}
