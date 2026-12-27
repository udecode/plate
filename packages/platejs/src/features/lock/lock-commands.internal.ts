import {
  contributionFacet,
  type Editor,
  getNodeAtDoc,
  isEditorDryRun,
  type NodeKey,
  type Path,
  type PluginNode,
  provide,
  type Range,
  selectionGet,
  type Step,
  type Transaction,
} from '../../core';
import {
  buildLockReadMethods,
  hasBlockingAncestorOrRootLock,
  isNodeLockedProp,
  mapProjectedPathToRaw,
  resolveRawElementTargets,
  sameRoot,
  toDocRoot,
} from './lock-policy.internal';
import {
  getLockInstance,
  getRawDocumentValue,
  isEditorReadOnly,
  LOCK_WRITE_EXEMPTION_CONTRIBUTION_ID,
  LOCK_WRITE_EXEMPTION_TAG,
  type LockLocation,
  type LockRefusal,
  type LockTargetOptions,
  type LockWriteExemptionSpec,
  resolveLockTarget,
} from './lock-types.internal';

function dryRunTouchLock(editor: Editor, origin: string): void {
  editor.tx((tx) => tx.setSelection(selectionGet(editor)), {
    merge: false,
    origin,
    save: false,
  });
}

function commitLockSteps(
  editor: Editor,
  steps: readonly Step[],
  origin: string,
  dryRun = false,
  explicitTx?: Transaction
): boolean {
  const activeTx = explicitTx ?? getLockInstance(editor)?.state?.activeTx;
  if (activeTx) {
    for (const step of steps) activeTx.pushStep(step);
    return true;
  }
  let pushed = false;
  const committed = editor.tx(
    (tx) => {
      for (const step of steps) tx.pushStep(step);
      pushed = true;
    },
    { merge: false, origin, save: false }
  );
  return dryRun ? pushed : committed !== null;
}

function performLockPaths(
  editor: Editor,
  paths: readonly Path[],
  origin: 'lock:lock' | 'lock:toggle',
  root: string,
  explicitTx?: Transaction
): boolean {
  if (isEditorReadOnly(editor)) return false;
  const lockState = getLockInstance(editor)?.state;
  const doc = getRawDocumentValue(editor);
  const docRoot = toDocRoot(root);
  const toLock = paths.filter(
    (p) => !isNodeLockedProp(getNodeAtDoc(doc, p, docRoot))
  );
  const eligible = toLock.filter(
    (p) => !hasBlockingAncestorOrRootLock(doc, lockState, [p], root)
  );
  if (eligible.length) toLock.splice(0, toLock.length, ...eligible);
  const dryRun = isEditorDryRun(editor);
  if (toLock.length === 0) {
    if (hasBlockingAncestorOrRootLock(doc, lockState, paths, root)) {
      return false;
    }
    if (dryRun) dryRunTouchLock(editor, origin);
    return true;
  }
  const steps: Step[] = toLock.map((p) => {
    const node = getNodeAtDoc(doc, p, docRoot) as {
      readonly locked?: unknown;
    } | null;
    return {
      kind: 'setProps',
      next: { locked: true },
      path: p,
      prev: { locked: node?.locked },
      ...(docRoot !== undefined ? { root: docRoot } : {}),
    };
  });
  for (const step of steps) {
    getLockInstance(editor)?.authorizeUnlockStep(step, dryRun);
  }
  return commitLockSteps(editor, steps, origin, dryRun, explicitTx);
}

function performUnlockPaths(
  editor: Editor,
  paths: readonly Path[],
  origin: 'lock:toggle' | 'lock:unlock',
  requireExistingLock: boolean,
  root: string,
  explicitTx?: Transaction
): boolean {
  if (isEditorReadOnly(editor)) return false;
  const inst = getLockInstance(editor);
  const lockState = inst?.state;
  const doc = getRawDocumentValue(editor);
  if (hasBlockingAncestorOrRootLock(doc, lockState, paths, root)) {
    return false;
  }
  const docRoot = toDocRoot(root);
  const dryRun = isEditorDryRun(editor);
  const persistedPaths = paths.filter((p) =>
    isNodeLockedProp(getNodeAtDoc(doc, p, docRoot))
  );
  if (persistedPaths.length > 0) {
    const steps: Step[] = persistedPaths.map((p) => ({
      kind: 'setProps',
      next: { locked: undefined },
      path: p,
      prev: { locked: true },
      ...(docRoot !== undefined ? { root: docRoot } : {}),
    }));
    const hasActiveTx = Boolean(explicitTx ?? lockState?.activeTx);
    if (!dryRun) inst?.setLiveUnlockTransient({ paths, root });
    for (const step of steps) inst?.authorizeUnlockStep(step, dryRun);
    try {
      return commitLockSteps(editor, steps, origin, dryRun, explicitTx);
    } finally {
      if (!dryRun && !hasActiveTx) {
        for (const step of steps) inst?.revokeLiveUnlockStep(step);
        inst?.clearLiveUnlockTransient();
      }
    }
  }
  if (
    requireExistingLock &&
    (!lockState ||
      !paths.some((p) => {
        const key = p.join(',');
        return lockState.lockedEntries.some(
          (e) => sameRoot(e.root, root) && e.path.join(',') === key
        );
      }))
  ) {
    return false;
  }
  if (dryRun) {
    dryRunTouchLock(editor, origin);
    return true;
  }
  for (const p of paths) inst?.api?.unlockPath(p, docRoot);
  return true;
}

/** Returns whether `at` (or any descendant or owned content root within `at`) is locked on `target`. */
export const containsLocked = (
  target: Editor | Transaction,
  at?: LockLocation | ReadonlyArray<NodeKey | string>
): boolean =>
  buildLockReadMethods(resolveLockTarget(target).editor).containsLocked(at);

/** Returns whether `at` (or the active selection) is locked directly or via an ancestor/root lock. */
export const isLocked = (
  target: Editor | Transaction,
  at?: LockLocation
): boolean => {
  const { editor } = resolveLockTarget(target);
  return getLockInstance(editor)?.read(editor).isLocked(at) ?? false;
};

/** Returns whether every targeted element at `at` carries its own direct lock. */
export const isOwnLocked = (
  target: Editor | Transaction,
  at?: LockLocation
): boolean => {
  const { editor } = resolveLockTarget(target);
  return getLockInstance(editor)?.read(editor).isOwnLocked(at) ?? false;
};

/** Returns whether `path` in `root` is locked directly, via an ancestor/root, or contains a locked descendant. */
export const isPathLocked = (
  target: Editor | Transaction,
  path: Path,
  root?: string
): boolean =>
  buildLockReadMethods(resolveLockTarget(target).editor).isPathLocked(
    path,
    root
  );

/** Returns whether any node covered by `range` in `root` is locked on `target`. */
export const isRangeLocked = (
  target: Editor | Transaction,
  range: Range,
  root?: string
): boolean =>
  buildLockReadMethods(resolveLockTarget(target).editor).isRangeLocked(
    range,
    root
  );

/** Subscribes to lock refusal notifications emitted when a write is blocked on `editor`. */
export const subscribeLockRefusals = (
  editor: Editor,
  listener: (refusal: LockRefusal) => void
): (() => void) =>
  getLockInstance(editor)?.api?.onRefusal(listener) ?? (() => {});

/** Locks the targeted block(s) on `target` (editor or active transaction). */
export const lockNodes = (
  target: Editor | Transaction,
  options?: LockTargetOptions
): boolean => {
  const { editor, tx } = resolveLockTarget(target);
  const { paths, root } = resolveRawElementTargets(editor, options?.at);
  return (
    paths.length > 0 && performLockPaths(editor, paths, 'lock:lock', root, tx)
  );
};

/** Unlocks the targeted block(s) on `target` (editor or active transaction). */
export const unlockNodes = (
  target: Editor | Transaction,
  options?: LockTargetOptions
): boolean => {
  const { editor, tx } = resolveLockTarget(target);
  const { paths, root } = resolveRawElementTargets(editor, options?.at);
  return (
    paths.length > 0 &&
    performUnlockPaths(editor, paths, 'lock:unlock', true, root, tx)
  );
};

/** Toggles the lock state of the targeted block(s) on `target` (editor or active transaction). */
export const toggleLock = (
  target: Editor | Transaction,
  options?: LockTargetOptions
): boolean => {
  const { editor, tx } = resolveLockTarget(target);
  const { paths, root } = resolveRawElementTargets(editor, options?.at);
  if (paths.length === 0) return false;
  const { isPathOwnLocked } = buildLockReadMethods(editor);
  return paths.every((p) => isPathOwnLocked(p, root))
    ? performUnlockPaths(editor, paths, 'lock:toggle', false, root, tx)
    : performLockPaths(editor, paths, 'lock:toggle', root, tx);
};

/** Imperatively locks a specific `path` in `root` on `target`'s lock controller. */
export const lockPath = (
  target: Editor | Transaction,
  path: Path,
  root?: string
): void => {
  const { editor } = resolveLockTarget(target);
  if (isEditorReadOnly(editor)) return;
  const mapped = mapProjectedPathToRaw(editor, path, root);
  if (!mapped) return;
  getLockInstance(editor)?.api?.lockPath(mapped, root);
};

/** Imperatively unlocks a specific `path` in `root` on `target`'s lock controller. */
export const unlockPath = (
  target: Editor | Transaction,
  path: Path,
  root?: string
): void => {
  const { editor } = resolveLockTarget(target);
  if (isEditorReadOnly(editor)) return;
  const mapped = mapProjectedPathToRaw(editor, path, root);
  if (!mapped) return;
  getLockInstance(editor)?.api?.unlockPath(mapped, root);
};

/** Imperatively locks an entire content `root` on `target`'s lock controller. */
export const lockRoot = (target: Editor | Transaction, root: string): void => {
  const { editor } = resolveLockTarget(target);
  if (!isEditorReadOnly(editor)) getLockInstance(editor)?.api?.lockRoot(root);
};

/** Imperatively unlocks an entire content `root` on `target`'s lock controller. */
export const unlockRoot = (
  target: Editor | Transaction,
  root: string
): void => {
  const { editor } = resolveLockTarget(target);
  if (!isEditorReadOnly(editor)) getLockInstance(editor)?.api?.unlockRoot(root);
};

/** Declares a write exemption plugin node allowing specific mutations on locked nodes. */
export function lockWriteExemption(
  spec: Readonly<{
    allow?: LockWriteExemptionSpec['allow'];
    id?: string;
    properties?: readonly string[];
  }>
): PluginNode {
  return provide(contributionFacet, {
    id: LOCK_WRITE_EXEMPTION_CONTRIBUTION_ID,
    value: Object.freeze({
      [LOCK_WRITE_EXEMPTION_TAG]: true as const,
      ...(spec.allow ? { allow: spec.allow } : {}),
      id: spec.id ?? 'lock-exemption',
      ...(spec.properties ? { properties: [...spec.properties] } : {}),
    }),
  });
}

/** Type guard checking whether a refusal object represents a lock refusal. */
export function isLockRefusal(value: unknown): value is LockRefusal {
  if (typeof value !== 'object' || value === null) return false;
  const { reason } = value as { reason?: unknown };
  if (typeof reason !== 'string') return false;
  if (reason === 'block-locked') {
    const { blockingKeys } = value as { blockingKeys?: unknown };
    return (
      blockingKeys === undefined ||
      (Array.isArray(blockingKeys) &&
        blockingKeys.every((key) => typeof key === 'string'))
    );
  }
  return reason.startsWith('path-locked:') || reason.startsWith('root-locked:');
}
