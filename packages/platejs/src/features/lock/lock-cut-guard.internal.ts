import {
  type Descendant,
  type Editor,
  getEditableElement,
  getNodeAtDoc,
  type Path,
  pathIsAncestor,
  pathStartsWith,
  selectionGet,
} from '../../core';
import {
  buildLockReadMethods,
  expandRangePaths,
  findPersistedBlockingNodes,
  resolveBlockingKeysFromNodes,
  sameRoot,
  toDocRoot,
} from './lock-policy.internal';
import {
  getLockInstance,
  getRawDocumentValue,
  type LockRefusalEvent,
} from './lock-types.internal';

type CutDocLike = {
  addEventListener: (
    type: string,
    listener: (ev: unknown) => void,
    capture: boolean
  ) => void;
  removeEventListener: (
    type: string,
    listener: (ev: unknown) => void,
    capture: boolean
  ) => void;
};

/** Attaches the capture-phase DOM cut guard blocking cuts across locked regions. */
export function attachLockCutGuard(editor: Editor): () => void {
  const { containsLocked, isRangeLocked } = buildLockReadMethods(editor);
  let attachedDoc: CutDocLike | null = null;

  const onCutCapture = (rawEv: unknown) => {
    const ev = rawEv as {
      readonly defaultPrevented?: boolean;
      readonly preventDefault?: () => void;
      readonly stopImmediatePropagation?: () => void;
      readonly target?: unknown;
    };
    if (ev.defaultPrevented) return;
    const editable = getEditableElement(editor) as {
      readonly contains?: (node: unknown) => boolean;
    } | null;
    if (!editable || typeof editable.contains !== 'function') return;
    if (!ev.target || !editable.contains(ev.target)) return;
    const sel = selectionGet(editor);
    if (!sel) return;
    const locked =
      sel.kind === 'text' ? isRangeLocked(sel, sel.root) : containsLocked(sel);
    if (!locked) return;
    // native-override: block native cut when selection includes locked document ranges
    ev.preventDefault?.();
    ev.stopImmediatePropagation?.();
    const lockState = getLockInstance(editor)?.state;
    if (!lockState) return;

    const cutRoot =
      'root' in sel && typeof sel.root === 'string' && sel.root !== 'main'
        ? sel.root
        : undefined;
    const cutDoc = getRawDocumentValue(editor);
    const blockingNodes: Descendant[] = [];
    const candidatePaths: Path[] = [];
    if (sel.kind === 'text') {
      candidatePaths.push(...expandRangePaths(cutDoc, sel, cutRoot));
    } else if (sel.kind === 'node') {
      candidatePaths.push(...sel.paths);
    } else if (sel.kind === 'grid') {
      const gridPaths =
        'paths' in sel &&
        Array.isArray((sel as { readonly paths?: unknown }).paths)
          ? (sel as { readonly paths: readonly Path[] }).paths
          : null;
      if (gridPaths && gridPaths.length > 0) {
        candidatePaths.push(...gridPaths);
      } else {
        const minR = Math.min(sel.anchorCell[0], sel.focusCell[0]);
        const maxR = Math.max(sel.anchorCell[0], sel.focusCell[0]);
        const minC = Math.min(sel.anchorCell[1], sel.focusCell[1]);
        const maxC = Math.max(sel.anchorCell[1], sel.focusCell[1]);
        for (let r = minR; r <= maxR; r += 1) {
          for (let c = minC; c <= maxC; c += 1) {
            candidatePaths.push([...sel.tablePath, r, c]);
          }
        }
      }
    }
    for (const p of candidatePaths) {
      for (const node of findPersistedBlockingNodes(cutDoc, p, cutRoot)) {
        if (!blockingNodes.includes(node)) blockingNodes.push(node);
      }
      for (const entry of lockState.lockedEntries) {
        if (
          entry.path.length > 0 &&
          sameRoot(entry.root, cutRoot) &&
          (pathStartsWith(p, entry.path) || pathIsAncestor(p, entry.path))
        ) {
          const node = getNodeAtDoc(cutDoc, entry.path, toDocRoot(entry.root));
          if (node && !blockingNodes.includes(node)) {
            blockingNodes.push(node);
          }
        }
      }
    }
    const blockingKeys = resolveBlockingKeysFromNodes(
      editor,
      blockingNodes,
      cutRoot
    );
    const refusal: LockRefusalEvent = {
      ...(blockingKeys ? { blockingKeys } : {}),
      reason: 'block-locked',
      ...(cutRoot !== undefined ? { root: cutRoot } : {}),
    };
    for (const l of lockState.refusalListeners) l(refusal);
  };

  const ensureCutGuardAttached = () => {
    if (attachedDoc) return;
    const editable = getEditableElement(editor) as {
      readonly ownerDocument?: CutDocLike | null;
    } | null;
    const doc = editable?.ownerDocument ?? null;
    if (doc && typeof doc.addEventListener === 'function') {
      attachedDoc = doc;
      doc.addEventListener('cut', onCutCapture, true);
    }
  };

  ensureCutGuardAttached();
  const unsub = editor.subscribe(() => {
    ensureCutGuardAttached();
  });

  return () => {
    unsub();
    if (attachedDoc) {
      attachedDoc.removeEventListener('cut', onCutCapture, true);
      attachedDoc = null;
    }
  };
}
