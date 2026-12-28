import {
  capabilityFacet,
  contributionFacet,
  definePlugin,
  type Descendant,
  type Editor,
  getNodeAtDoc,
  htmlRule,
  InsertBreak,
  isElementNode,
  keymap,
  lifecycleFacet,
  LockPolicyPort,
  nodeGet,
  nodeKey,
  type NodeKey,
  nodesGet,
  nodesInsert,
  override,
  type Path,
  pathEquals,
  pointsEnd,
  pointsStart,
  propertySchema,
  provide,
  type Range,
  rangeIsCollapsed,
  selectionGet,
  type Step,
} from '../../core';
import { createLockCapability } from './lock-capability.internal';
import { toggleLock } from './lock-commands.internal';
import { attachLockCutGuard } from './lock-cut-guard.internal';
import {
  collectLockedDescendantNodes,
  collectLockExemptionsFromEditor,
  expandRangePaths,
  findPersistedBlockingNodes,
  hasPersistedLockAtOrAbove,
  isNamedRootOwnerLocked,
  isNodeLockedProp,
  isStateRootLocked,
  resolveBlockingKeysFromNodes,
  sameRoot,
  treeHasLockedDescendant,
} from './lock-policy.internal';
import {
  getLockInstance,
  getRawDocumentValue,
  type LockPluginOptions,
  notifyRefusal,
  resolveLockTarget,
} from './lock-types.internal';

export { createLockCapability } from './lock-capability.internal';
export {
  containsLocked,
  isLocked,
  isLockRefusal,
  isOwnLocked,
  isPathLocked,
  isRangeLocked,
  lockNodes,
  lockPath,
  lockRoot,
  lockWriteExemption,
  subscribeLockRefusals,
  toggleLock,
  unlockNodes,
  unlockPath,
  unlockRoot,
} from './lock-commands.internal';
export {
  LOCK_CAPABILITY_ID,
  type LockApi,
  type LockController,
  type LockedPathEntry,
  type LockLocation,
  type LockPluginOptions,
  type LockRefusal,
  type LockRefusalEvent,
  type LockState,
  type LockTargetOptions,
} from './lock-types.internal';

const COPY_STRIP_ORIGINS = new Set([
  'clipboard:paste',
  'dnd:copy',
  'dom:drag-drop',
  'paste',
  'transfer:copy',
]);

/** Headless plugin enforcing block, path, and root edit locks with commands. */
const lockHtml = {
  match: [{ attributes: { 'data-editor-html-locked': 'true' } }],
  encode: (ctx: unknown) =>
    ctx && typeof ctx === 'object' && 'value' in ctx && ctx.value === true
      ? { attributes: { 'data-editor-html-locked': 'true' } }
      : undefined,
  decode: () => true,
};

/** Protect locked content from edits and clipboard cuts. */
export const LockPlugin =
  /*#__PURE__*/
  definePlugin<LockPluginOptions>({
    build: ({ options }) => [
      provide(capabilityFacet, createLockCapability(options)),
      propertySchema(
        'locked',
        {
          lifecycle: { copy: 'drop' },
          target: { kind: 'not', target: { kind: 'group', group: 'inline' } },
          value: { kind: 'boolean' },
        },
        'element',
        'lock'
      ),
      htmlRule('lock', lockHtml),
      provide(lifecycleFacet, {
        key: 'lock',
        mount: ({ editor }) => {
          const inst = getLockInstance(editor);
          inst?.setExemptions(collectLockExemptionsFromEditor(editor));

          const detachCutGuard = attachLockCutGuard(editor);

          const unsubCommit = editor.subscribeCommit((commit) => {
            if (!commit.docChanged) return;
            const origin = commit.meta.origin ?? '';
            const isCopyOrPaste =
              COPY_STRIP_ORIGINS.has(origin) || commit.tags.includes('paste');
            if (!isCopyOrPaste) return;

            const lockedPathsToStrip: Array<{
              readonly path: Path;
              readonly root?: string;
            }> = [];
            const collectLockedInInserted = (
              nodes: readonly Descendant[],
              parentPath: Path,
              startIdx: number,
              stepRoot?: string
            ) => {
              for (let i = 0; i < nodes.length; i += 1) {
                const n = nodes[i];
                const p = [...parentPath, startIdx + i];
                if (isElementNode(n)) {
                  if (isNodeLockedProp(n)) {
                    lockedPathsToStrip.push({ path: p, root: stepRoot });
                  }
                  if (n.children.length > 0) {
                    collectLockedInInserted(n.children, p, 0, stepRoot);
                  }
                }
              }
            };
            for (const step of commit.steps) {
              if (step.kind === 'spliceChildren' && step.insert.length > 0) {
                collectLockedInInserted(
                  step.insert,
                  step.path,
                  step.index,
                  step.root
                );
              }
            }
            if (lockedPathsToStrip.length === 0) return;

            const lockInst = getLockInstance(editor);
            const docNow = getRawDocumentValue(editor);
            const steps: Step[] = [];
            for (const item of lockedPathsToStrip) {
              const nodeNow = getNodeAtDoc(docNow, item.path, item.root);
              if (isNodeLockedProp(nodeNow)) {
                steps.push({
                  kind: 'setProps',
                  next: { locked: undefined },
                  path: item.path,
                  prev: { locked: true },
                  ...(item.root !== undefined ? { root: item.root } : {}),
                });
              }
            }
            if (steps.length === 0) return;
            for (const s of steps) lockInst?.authorizeUnlockStep(s, false);
            try {
              editor.tx(
                (tx) => {
                  for (const s of steps) tx.pushStep(s);
                },
                { merge: false, origin: 'lock:strip-copied', save: false }
              );
            } finally {
              for (const s of steps) lockInst?.revokeLiveUnlockStep(s);
            }
          });

          return () => {
            detachCutGuard();
            unsubCommit();
          };
        },
      }),
      provide(contributionFacet, {
        id: 'transfer.veto',
        pluginKey: 'lock',
        value: (
          input: Record<string, unknown>,
          targetEditor: Editor
        ): boolean => {
          const report = (
            editor: Editor,
            nodes: readonly Descendant[],
            root?: string
          ) => {
            const state = getLockInstance(editor)?.state;
            if (input.execute === true && state) {
              const blockingKeys = resolveBlockingKeysFromNodes(
                editor,
                nodes,
                root
              );
              notifyRefusal(state, {
                reason: 'block-locked',
                ...(blockingKeys ? { blockingKeys } : {}),
              });
            }
            return true;
          };
          const targetSel = selectionGet(targetEditor);
          const targetRoot =
            typeof input.targetRoot === 'string'
              ? input.targetRoot
              : (targetEditor?.state.root ??
                (targetSel &&
                'root' in targetSel &&
                typeof targetSel.root === 'string' &&
                targetSel.root !== 'main'
                  ? targetSel.root
                  : undefined));
          const targetLockInst = getLockInstance(targetEditor);
          if (
            isStateRootLocked(targetLockInst?.state, targetRoot) ||
            (targetRoot !== undefined &&
              isStateRootLocked(targetLockInst?.state, undefined))
          ) {
            return true;
          }

          const rawTarget = input.target;
          const targetPath =
            Array.isArray(rawTarget) && Array.isArray(rawTarget[1])
              ? (rawTarget[1] as Path)
              : null;
          const { edge } = input;

          if (input.intent === 'move') {
            const fromEditor =
              (input.from as Editor | undefined) ?? targetEditor;
            const fromSel = selectionGet(fromEditor);
            const fromRoot =
              typeof input.fromRoot === 'string'
                ? input.fromRoot
                : (fromEditor?.state.root ??
                  (fromSel &&
                  'root' in fromSel &&
                  typeof fromSel.root === 'string' &&
                  fromSel.root !== 'main'
                    ? fromSel.root
                    : undefined));
            const fromLockInst = getLockInstance(fromEditor);
            if (
              isStateRootLocked(fromLockInst?.state, fromRoot) ||
              (fromRoot !== undefined &&
                isStateRootLocked(fromLockInst?.state, undefined))
            ) {
              return true;
            }
            const payload = input.payload as
              | {
                  readonly kind?: string;
                  readonly nodes?: readonly Descendant[];
                  readonly range?: Range;
                  readonly parentKeys?: ReadonlyArray<NodeKey | null>;
                }
              | undefined;
            if (payload?.kind === 'text' && payload.range) {
              const doc = getRawDocumentValue(fromEditor);
              const port = fromEditor.getPort(LockPolicyPort);
              for (const path of expandRangePaths(
                doc,
                payload.range,
                fromRoot
              )) {
                if (port?.isPathLocked(path, fromRoot)) {
                  return report(
                    fromEditor,
                    findPersistedBlockingNodes(doc, path, fromRoot),
                    fromRoot
                  );
                }
              }
            }
            if (payload?.kind === 'nodes') {
              const fromDoc = getRawDocumentValue(fromEditor);
              const fromLockPort = fromEditor.getPort(LockPolicyPort);
              for (const node of payload.nodes ?? []) {
                if (!isElementNode(node)) continue;
                if (
                  isNodeLockedProp(node) ||
                  treeHasLockedDescendant([node], fromDoc)
                ) {
                  const locked: Descendant[] = [];
                  collectLockedDescendantNodes([node], locked);
                  return report(fromEditor, locked, fromRoot);
                }
                const key = nodeKey(fromEditor, node, fromRoot);
                if (key) {
                  const found = nodesGet(fromEditor, key, fromRoot);
                  if (found && fromLockPort?.isPathLocked(found[1], fromRoot)) {
                    return true;
                  }
                }
              }
              for (const parentKey of payload.parentKeys ?? []) {
                if (!parentKey) continue;
                const found = nodesGet(fromEditor, parentKey, fromRoot);
                if (
                  found &&
                  (hasPersistedLockAtOrAbove(fromDoc, found[1], fromRoot) ||
                    fromLockPort?.isPathLocked(found[1], fromRoot))
                ) {
                  return true;
                }
              }
            }
          }

          if (targetPath && targetPath.length > 0) {
            const targetDoc = getRawDocumentValue(targetEditor);
            const targetLockPort = targetEditor.getPort(LockPolicyPort);
            const checkPath =
              edge === 'inside' ? targetPath : targetPath.slice(0, -1);
            if (
              checkPath.length > 0 &&
              (hasPersistedLockAtOrAbove(targetDoc, checkPath, targetRoot) ||
                targetLockPort?.isPathLocked(checkPath, targetRoot))
            ) {
              return report(
                targetEditor,
                findPersistedBlockingNodes(targetDoc, checkPath, targetRoot),
                targetRoot
              );
            }
          }

          return false;
        },
      }),
      keymap('lock', {
        toggle: {
          handler: ({ editor }): boolean => {
            if (!getLockInstance(editor)) return false;
            toggleLock(editor);
            return true;
          },
          keys: 'mod+shift+l',
        },
      }),
      override(InsertBreak, ({ next, tx }) => {
        const sel = tx.selection();
        if (!sel || sel.kind !== 'text' || !rangeIsCollapsed(sel)) {
          return next();
        }
        const cmdEditor = resolveLockTarget(tx).editor;
        const root = sel.root && sel.root !== 'main' ? sel.root : undefined;
        const lockState = getLockInstance(cmdEditor)?.state;
        if (isStateRootLocked(lockState, root)) {
          return next();
        }

        const rawDoc = tx.getValue();
        if (isNamedRootOwnerLocked(rawDoc, root)) {
          return next();
        }
        const caretPath = sel.anchor.path;
        let highestLockedPath: Path | null = null;
        for (let depth = 1; depth <= caretPath.length; depth += 1) {
          const candidate = caretPath.slice(0, depth);
          const node = getNodeAtDoc(rawDoc, candidate, root);
          if (
            isNodeLockedProp(node) ||
            Boolean(
              lockState?.lockedEntries.some(
                (e) => sameRoot(e.root, root) && pathEquals(e.path, candidate)
              )
            )
          ) {
            highestLockedPath = candidate;
            break;
          }
        }
        if (!highestLockedPath) return next();

        const startPt = pointsStart(tx, highestLockedPath, root);
        const endPt = pointsEnd(tx, highestLockedPath, root);
        const isAtStart = Boolean(
          startPt &&
          pathEquals(sel.anchor.path, startPt.path) &&
          sel.anchor.offset === startPt.offset
        );
        const isAtEnd = Boolean(
          endPt &&
          pathEquals(sel.anchor.path, endPt.path) &&
          sel.anchor.offset === endPt.offset
        );

        if (!isAtStart && !isAtEnd) return next();

        const parentPath = highestLockedPath.slice(0, -1);
        const blockIdx = highestLockedPath.at(-1) ?? 0;
        const insertIdx = isAtStart ? blockIdx : blockIdx + 1;
        const parent = parentPath.length
          ? nodeGet(tx, parentPath, root)
          : undefined;
        const rawBlock = tx.schema.createDefaultChild(
          isElementNode(parent) ? parent.type : undefined
        );
        if (
          !isElementNode(rawBlock) ||
          tx.schema.validateNodeProps?.(rawBlock) === false
        ) {
          return next();
        }
        const hydrateEditableChild = (
          node: Descendant,
          depth = 0
        ): Descendant => {
          if (
            depth >= 4 ||
            !isElementNode(node) ||
            tx.schema.isVoid(node) ||
            node.children.length > 0
          ) {
            return node;
          }
          const child = tx.schema.createDefaultChild(node.type);
          if (!child) return node;
          return {
            ...node,
            children: [hydrateEditableChild(child, depth + 1)],
          };
        };
        const block = hydrateEditableChild(rawBlock);
        if (!isElementNode(block)) {
          return next();
        }
        tx.history.newBatch();
        const insertedBlockPath: Path = [...parentPath, insertIdx];
        nodesInsert(tx, [block], { at: insertedBlockPath, root });
        const insertedPt = pointsStart(tx, insertedBlockPath, root);
        if (!insertedPt) {
          return next();
        }
        const insertedPath: Path = insertedPt.path;
        const insertedOffset = insertedPt.offset;
        tx.setSelection({
          anchor: {
            offset: insertedOffset,
            path: insertedPath,
            ...(root !== undefined ? { root } : {}),
          },
          focus: {
            offset: insertedOffset,
            path: insertedPath,
            ...(root !== undefined ? { root } : {}),
          },
          kind: 'text',
          ...(root !== undefined ? { root } : {}),
        });
        return true;
      }),
    ],
    key: 'lock',
    options: {
      initialLockedPaths: [] as readonly Path[],
      initialLockedRoots: [] as readonly string[],
    },
  });
