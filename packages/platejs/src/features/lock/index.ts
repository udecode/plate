import {
  chainAt,
  contributionFacet,
  definePlugin,
  type Editor,
  editorOf,
  elementOf,
  ends,
  htmlRule,
  InsertBreak,
  invariantFacet,
  isCollapsed,
  keymap,
  lifecycleFacet,
  type NodeKey,
  override,
  type PluginNode,
  point,
  propertySchema,
  provide,
  rangeOf,
  replace,
  select,
  selectionOf,
  setProps,
  span,
  type Span,
  type Transaction,
  transferFacet,
} from '../../core';
import { hostOf } from '../../core/reader';
import { selectionRoot } from '../../core/tree-selection';
import {
  advanceLocks,
  collectExemptions,
  getLockRuntime,
  getOrCreateLockRuntime,
  isBlockOwnLocked,
  isNodeLockedProp,
  isPointLockedInState,
  isRootLockedInRuntime,
  isSpanLockedInState,
  isTx,
  LOCK_WRITE_EXEMPTION_CONTRIBUTION_ID,
  LOCK_WRITE_EXEMPTION_TAG,
  type LockLocation,
  type LockPluginOptions,
  type LockRefusal,
  type LockRefusalEvent,
  type LockRuntime,
  type LockTargetOptions,
  type LockWriteExemptionSpec,
  mapPosToStart,
  normalizeRoot,
  notifyLockRefusal,
  resolveTargetBlocks,
  stripLockedFromNodes,
} from './state';

export {
  type LockLocation,
  type LockPluginOptions,
  type LockRefusal,
  type LockRefusalEvent,
  type LockTargetOptions,
  type LockWriteExemptionSpec,
};

const lockHtml = {
  decode: () => true,
  encode: (ctx: unknown) =>
    ctx && typeof ctx === 'object' && 'value' in ctx && ctx.value === true
      ? { attributes: { 'data-editor-html-locked': 'true' } }
      : undefined,
  match: [{ attributes: { 'data-editor-html-locked': 'true' } }],
};

/** Returns whether `at` (or any descendant) is locked on `target`. */
export function containsLocked(
  target: Editor | Transaction,
  at?: LockLocation | ReadonlyArray<NodeKey | string>
): boolean {
  const editor = editorOf(target);
  const rt = getLockRuntime(editor);
  const { state } = target;
  if (Array.isArray(at)) {
    return at.some((key) => {
      const blk = elementOf(state, key as NodeKey);
      return blk
        ? isSpanLockedInState(state, rt, span(blk.at, blk.end + 1, blk.root))
        : false;
    });
  }
  const blocks = resolveTargetBlocks(target, at as LockLocation | undefined);
  return blocks.some((blk) =>
    isSpanLockedInState(state, rt, span(blk.at, blk.end + 1, blk.root))
  );
}

/** Returns whether `at` (or the active selection) is locked directly or via an ancestor/root lock. */
export function isLocked(
  target: Editor | Transaction,
  at?: LockLocation
): boolean {
  const editor = editorOf(target);
  const rt = getLockRuntime(editor);
  const { state } = target;
  if (isRootLockedInRuntime(rt)) return true;
  const blocks = resolveTargetBlocks(target, at);
  if (blocks.length === 0) return false;
  return blocks.some((blk) =>
    isPointLockedInState(state, rt, point(blk.start, blk.root))
  );
}

/** Returns whether every targeted element at `at` carries its own direct lock. */
export function isOwnLocked(
  target: Editor | Transaction,
  at?: LockLocation
): boolean {
  const editor = editorOf(target);
  const rt = getLockRuntime(editor);
  const blocks = resolveTargetBlocks(target, at);
  return blocks.length > 0 && blocks.every((blk) => isBlockOwnLocked(rt, blk));
}

/** Returns whether any node covered by `range` is locked on `target`. */
export function isRangeLocked(
  target: Editor | Transaction,
  range: Span
): boolean {
  const editor = editorOf(target);
  return isSpanLockedInState(target.state, getLockRuntime(editor), range);
}

/** Subscribes to lock refusal notifications emitted when a write is blocked on `editor`. */
export function subscribeLockRefusals(
  editor: Editor,
  listener: (refusal: LockRefusal) => void
): () => void {
  const rt = getOrCreateLockRuntime(editor);
  rt.refusalListeners.add(listener);
  return () => {
    rt.refusalListeners.delete(listener);
  };
}

/** Locks the targeted block(s) on `target` (editor or active transaction). */
export function lockNodes(
  target: Editor | Transaction,
  options?: LockTargetOptions
): boolean {
  const editor = editorOf(target);
  if (editor.readOnly) return false;
  const rt = getOrCreateLockRuntime(editor);
  const blocks = resolveTargetBlocks(target, options?.at);
  if (blocks.length === 0) return false;
  const apply = (tx: Transaction): boolean => {
    rt.allowUnlockDepth += 1;
    try {
      for (const blk of blocks) {
        if (!isNodeLockedProp(blk.node)) {
          setProps(tx, blk.key, { locked: true });
        }
      }
      return true;
    } finally {
      rt.allowUnlockDepth -= 1;
    }
  };
  if (isTx(target)) return apply(target);
  const res = editor.updateResult(apply, { merge: false, save: false });
  return res.status !== 'refused' && res.value;
}

/** Unlocks the targeted block(s) on `target` (editor or active transaction). */
export function unlockNodes(
  target: Editor | Transaction,
  options?: LockTargetOptions
): boolean {
  const editor = editorOf(target);
  if (editor.readOnly) return false;
  const rt = getOrCreateLockRuntime(editor);
  const blocks = resolveTargetBlocks(target, options?.at);
  if (blocks.length === 0) return false;
  const apply = (tx: Transaction): boolean => {
    rt.allowUnlockDepth += 1;
    const { size } = rt.lockedKeys;
    try {
      let changed = false;
      for (const blk of blocks) {
        if (isNodeLockedProp(blk.node)) {
          setProps(tx, blk.key, { locked: null });
          changed = true;
        }
        if (rt.lockedKeys.has(blk.key)) {
          if (!hostOf(editor).isDry) rt.lockedKeys.delete(blk.key);
          changed = true;
        }
      }
      return changed;
    } finally {
      rt.allowUnlockDepth -= 1;
      if (size !== rt.lockedKeys.size) editor.refresh();
    }
  };
  if (isTx(target)) return apply(target);
  const res = editor.updateResult(apply, { merge: false, save: false });
  return res.status !== 'refused' && res.value;
}

/** Toggles the lock state of the targeted block(s) on `target` (editor or active transaction). */
export function toggleLock(
  target: Editor | Transaction,
  options?: LockTargetOptions
): boolean {
  const blocks = resolveTargetBlocks(target, options?.at);
  if (blocks.length === 0) return false;
  const rt = getLockRuntime(editorOf(target));
  return blocks.every((blk) => isBlockOwnLocked(rt, blk))
    ? unlockNodes(target, options)
    : lockNodes(target, options);
}

function changeLocks(
  target: Editor | Transaction,
  apply: (locks: LockRuntime) => void
) {
  const editor = editorOf(target);
  if (editor.readOnly || hostOf(editor).isDry) return;
  const rt = getOrCreateLockRuntime(editor);
  const size = rt.lockedKeys.size + rt.lockedRoots.size;
  apply(rt);
  if (size !== rt.lockedKeys.size + rt.lockedRoots.size) editor.refresh();
}

/** Imperatively locks a specific node key on `target`. */
export function lockKey(target: Editor | Transaction, key: NodeKey): void {
  changeLocks(target, (rt) => rt.lockedKeys.add(key));
}

/** Imperatively unlocks a specific node key on `target`. */
export function unlockKey(target: Editor | Transaction, key: NodeKey): void {
  changeLocks(target, (rt) => rt.lockedKeys.delete(key));
}

/** Imperatively locks an entire content `root` on `target`. */
export function lockRoot(target: Editor | Transaction, root: string): void {
  changeLocks(target, (rt) => rt.lockedRoots.add(normalizeRoot(root)));
}

/** Imperatively unlocks an entire content `root` on `target`. */
export function unlockRoot(target: Editor | Transaction, root: string): void {
  changeLocks(target, (rt) => rt.lockedRoots.delete(normalizeRoot(root)));
}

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
  const { code, reason } = value as { code?: unknown; reason?: unknown };
  const tag =
    typeof reason === 'string'
      ? reason
      : typeof code === 'string'
        ? code
        : null;
  if (!tag) return false;
  if (tag === 'block-locked') {
    const { blockingKeys } = value as { blockingKeys?: unknown };
    return (
      blockingKeys === undefined ||
      (Array.isArray(blockingKeys) &&
        blockingKeys.every((key) => typeof key === 'string'))
    );
  }
  return tag.startsWith('path-locked:') || tag.startsWith('root-locked:');
}

/** Protect locked content from edits and clipboard cuts. */
export const LockPlugin =
  /*#__PURE__*/
  definePlugin<LockPluginOptions>({
    build: ({ options }) => [
      ...propertySchema('locked', { kind: 'boolean' }, 'lock'),
      ...htmlRule('lock', lockHtml),
      provide(lifecycleFacet, {
        key: 'lock',
        onCommit: ({ receipt }) => advanceLocks(receipt),
        mount: ({ editor }) => {
          getOrCreateLockRuntime(editor, options);
        },
      }),
      provide(invariantFacet, {
        check: (start, _next, change) => {
          if (change.steps.every((s) => s.kind === 'selection')) return null;
          const { editor, isDry } = hostOf(start);
          const rt = editor ? getLockRuntime(editor) : undefined;
          const refuse = (event: LockRefusalEvent) => {
            if (!isDry) notifyLockRefusal(rt, event);
          };
          // Check persisted locked properties on touched nodes in start state.
          for (let i = 0; i < change.steps.length; i += 1) {
            const step = change.steps[i];
            if (
              step.kind === 'selection' ||
              step.kind === 'record' ||
              step.kind === 'meta'
            ) {
              continue;
            }
            if (step.kind === 'props') {
              const keys = [...Object.keys(step.set), ...step.unset];
              if (keys.length === 1 && keys[0] === 'locked') continue;
              if (rt && isRootLockedInRuntime(rt, step.at.root)) {
                refuse({
                  reason: `root-locked:${step.at.root}`,
                  root: step.at.root,
                });
                return `root-locked:${step.at.root}`;
              }
              if (rt && rt.allowUnlockDepth > 0) continue;
              const size = start.doc.size(step.at.root);
              const startPos = mapPosToStart(
                step.at.pos,
                step.at.root,
                change.steps,
                change.inverse,
                i,
                size
              );
              const targetPos = startPos < size ? startPos + 1 : startPos;
              const chain = chainAt(start, point(targetPos, step.at.root));
              const lockedAnc = chain.find(
                (anc) =>
                  isNodeLockedProp(anc.node) ||
                  Boolean(rt?.lockedKeys.has(anc.key))
              );
              if (lockedAnc) {
                const exemptions = editor ? collectExemptions(editor) : [];
                const exempted = exemptions.some((ex) => {
                  if (
                    ex.properties &&
                    keys.every((k) => ex.properties?.includes(k))
                  ) {
                    return true;
                  }
                  return Boolean(
                    ex.allow?.({
                      element: lockedAnc.node,
                      modifications: step.set,
                      root: step.at.root,
                    })
                  );
                });
                if (!exempted) {
                  refuse({
                    blockingKeys: [lockedAnc.key],
                    reason: 'block-locked',
                    root: step.at.root,
                  });
                  return 'block-locked';
                }
              }
              continue;
            }
            if (step.kind === 'root') {
              if (isRootLockedInRuntime(rt, step.name)) {
                refuse({
                  reason: `root-locked:${step.name}`,
                  root: step.name,
                });
                return `root-locked:${step.name}`;
              }
              continue;
            }
            if (rt && rt.allowUnlockDepth > 0) continue;
            if ('range' in step) {
              const { from, root, to } = ends(step.range);
              const size = start.doc.size(root);
              const sFrom = mapPosToStart(
                from,
                root,
                change.steps,
                change.inverse,
                i,
                size
              );
              const sTo = mapPosToStart(
                to,
                root,
                change.steps,
                change.inverse,
                i,
                size
              );
              if (isSpanLockedInState(start, rt, span(sFrom, sTo, root))) {
                const keys = new Set<NodeKey>();
                for (const p of [sFrom, sTo]) {
                  for (const anc of chainAt(start, point(p, root))) {
                    if (
                      isNodeLockedProp(anc.node) ||
                      Boolean(rt?.lockedKeys.has(anc.key))
                    ) {
                      keys.add(anc.key);
                    }
                  }
                }
                if (sTo > sFrom) {
                  for (const [k, , node] of start.doc.nodes(
                    span(sFrom, sTo, root)
                  )) {
                    if (isNodeLockedProp(node) || rt?.lockedKeys.has(k)) {
                      keys.add(k);
                    }
                  }
                }
                refuse({
                  ...(keys.size > 0 ? { blockingKeys: [...keys] } : {}),
                  reason: 'block-locked',
                  root,
                });
                return 'block-locked';
              }
            } else if ('at' in step) {
              const startPos = mapPosToStart(
                step.at.pos,
                step.at.root,
                change.steps,
                change.inverse,
                i,
                start.doc.size(step.at.root)
              );
              if (
                isPointLockedInState(start, rt, point(startPos, step.at.root))
              ) {
                const keys = chainAt(start, point(startPos, step.at.root))
                  .filter(
                    (anc) =>
                      isNodeLockedProp(anc.node) ||
                      Boolean(rt?.lockedKeys.has(anc.key))
                  )
                  .map((anc) => anc.key);
                refuse({
                  ...(keys.length > 0 ? { blockingKeys: keys } : {}),
                  reason: 'block-locked',
                  root: step.at.root,
                });
                return 'block-locked';
              }
            }
          }
          return null;
        },
        pluginKey: 'lock',
      }),
      provide(transferFacet, {
        allow: (op, at, state) => {
          if (op === 'copy') return true;
          const rt = getLockRuntime(editorOf(state));
          if (isRootLockedInRuntime(rt, at ? selectionRoot(at) : undefined)) {
            return false;
          }
          if (!at) return true;
          return !isSpanLockedInState(state, rt, at);
        },
        onCopy: (slice) => ({
          ...slice,
          value: {
            ...slice.value,
            children: stripLockedFromNodes(slice.value.children),
          },
        }),
        onPaste: (slice) => ({
          ...slice,
          value: {
            ...slice.value,
            children: stripLockedFromNodes(slice.value.children),
          },
        }),
        pluginKey: 'lock',
      }),
      keymap(
        'lock',
        {
          toggle: {
            handler: ({ editor }): boolean => toggleLock(editor),
            keys: 'mod+shift+l',
          },
        },
        { precedence: 'low' }
      ),
      override(InsertBreak, ({ input, next, tx }) => {
        const range = rangeOf(selectionOf(tx));
        if (!range || !isCollapsed(range)) return next(input);
        const rt = getLockRuntime(editorOf(tx));
        if (isRootLockedInRuntime(rt, selectionRoot(range))) return next(input);
        const lockedAnc = chainAt(tx.state, range.anchor).find(
          (anc) => isNodeLockedProp(anc.node) || rt?.lockedKeys.has(anc.key)
        );
        if (!lockedAnc) return next(input);
        const isAtStart = range.anchor.pos === lockedAnc.start;
        const isAtEnd = range.anchor.pos === lockedAnc.end;
        if (!isAtStart && !isAtEnd) return next(input);
        const insertPos = isAtStart ? lockedAnc.at : lockedAnc.end + 1;
        replace(tx, insertPos, insertPos, lockedAnc.root, [
          { children: [], type: 'paragraph' },
        ]);
        select(tx, point(insertPos + 1, lockedAnc.root));
        return true;
      }),
    ],
    key: 'lock',
    options: {
      initialLockedKeys: [] as readonly NodeKey[],
      initialLockedRoots: [] as readonly string[],
    },
  });
