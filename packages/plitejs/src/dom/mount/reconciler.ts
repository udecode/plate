import type { Descendant, Element, Selection, Text } from '../../interfaces';
import type { KernelStep, TextSpliceStep } from '../../kernel/steps';
import { resolveLeafTextNode } from './dom-mapping';
import { getMountedSelection } from './mounted-selection-writes';
import {
  type MountCommitLike,
  type MountedDecorationDriver,
  type MountedViewController,
  SLOT_DIRTY_ATTRS,
  SLOT_DIRTY_LAYOUT,
  SLOT_DIRTY_MARKS,
  SLOT_DIRTY_TEXT,
  type TextNodeDom,
} from './types';

const ZWS = '\uFEFF';

const isEl = (n: unknown): n is Element =>
  typeof n === 'object' && n !== null && Array.isArray((n as Element).children);

const isTx = (n: unknown): n is Text =>
  typeof n === 'object' && n !== null && typeof (n as Text).text === 'string';

const getModelTextAt = (
  children: readonly Descendant[],
  path: readonly number[]
): Text | null => {
  let cur: Descendant | undefined = children[path[0]];

  for (let i = 1; i < path.length; i += 1) {
    if (!cur || !isEl(cur)) return null;
    cur = cur.children[path[i]];
  }

  return cur && isTx(cur) ? cur : null;
};

type FastTextSpliceOutcome = 'fallback' | 'patched' | 'unchanged';

/**
 * In-place CharacterData.replaceData() fast lane.
 * Returns `'unchanged'` when Blink already mutated the Text node natively,
 * `'patched'` when updated in-place without recreating elements, or `'fallback'`.
 */
const tryFastTextSplice = (
  view: MountedViewController,
  step: TextSpliceStep,
  children: readonly Descendant[],
  nextSel?: Selection
): FastTextSpliceOutcome => {
  const { path } = step;

  if (path.length < 2) return 'fallback';
  const blockIdx = path[0];
  const block = children[blockIdx];

  if (!block || !isEl(block)) return 'fallback';
  const blockEl = view.getBlockElement(blockIdx);

  if (!blockEl) return 'fallback';

  const modelLeaf = getModelTextAt(children, path);

  if (!modelLeaf) return 'fallback';

  // Empty <-> non-empty transition changes <br> / ZWS structure; fall back to single-block patch.
  if (modelLeaf.text.length === 0) return 'fallback';

  const tn = resolveLeafTextNode(blockEl, block, path.slice(1));

  if (!tn) return 'fallback';

  const curData = tn.data;

  if (curData === modelLeaf.text) {
    blockEl.__edNode = block;

    return 'unchanged';
  }

  if (curData === ZWS) {
    tn.replaceData(0, curData.length, modelLeaf.text);
    blockEl.__edNode = block;

    return 'patched';
  }

  // Verify expected length before surgical replaceData; fall back safely on any drift.
  if (
    step.offset >= 0 &&
    step.offset + step.removed.length <= curData.length &&
    curData.length - step.removed.length + step.inserted.length ===
      modelLeaf.text.length
  ) {
    // Live-range-preserving prefix insert: when caret sits at offset 0 of a single
    // Text node and the model advances caret to `step.inserted.length` (e.g. redo),
    // inserting a prefix Text node and calling `parent.normalize()` shifts Blink's
    // live DOM selection to `(mergedTn, inserted.length)` per the W3C DOM spec
    // without calling `selection.collapse()` (avoiding O(N) Editor::SyncSelection).
    if (
      step.offset === 0 &&
      step.removed.length === 0 &&
      step.inserted.length > 0 &&
      tn.parentNode &&
      tn.previousSibling?.nodeType !== 3 &&
      tn.nextSibling?.nodeType !== 3 &&
      nextSel &&
      'anchor' in nextSel &&
      nextSel.anchor.offset === step.inserted.length &&
      nextSel.focus.offset === step.inserted.length &&
      nextSel.anchor.path.length === path.length &&
      nextSel.focus.path.length === path.length &&
      nextSel.anchor.path.every((v, i) => v === path[i]) &&
      nextSel.focus.path.every((v, i) => v === path[i])
    ) {
      const root = view.editable.getRootNode?.();
      const tree =
        root && (root.nodeType === 9 || root.nodeType === 11)
          ? (root as Document | ShadowRoot)
          : view.editable.ownerDocument;
      const domSel = getMountedSelection(tree);

      if (
        domSel &&
        domSel.isCollapsed &&
        domSel.anchorNode === tn &&
        domSel.anchorOffset === 0
      ) {
        const parent = tn.parentNode;
        const prefix = view.editable.ownerDocument.createTextNode(
          step.inserted
        ) as TextNodeDom;

        tn.before(prefix);
        parent.normalize();

        if (prefix.isConnected && prefix.data === modelLeaf.text) {
          if (parent === blockEl && parent.childNodes.length === 1) {
            blockEl.__edTextNode = prefix;
          }
          blockEl.__edNode = block;

          return 'patched';
        }
      }
    }

    tn.replaceData(step.offset, step.removed.length, step.inserted);
    if (tn.data === modelLeaf.text) {
      blockEl.__edNode = block;

      return 'patched';
    }
    // Recover directly in-place if content differed at splice offset.
    tn.data = modelLeaf.text;
    blockEl.__edNode = block;

    return 'patched';
  }

  tn.data = modelLeaf.text;
  blockEl.__edNode = block;

  return 'patched';
};

const collectAffectedBlockIndices = (
  steps: readonly KernelStep[]
): Set<number> | null => {
  const dirty = new Set<number>();

  for (const step of steps) {
    switch (step.kind) {
      case 'text-splice':
      case 'node-props': {
        if (step.path.length === 0) return null;
        dirty.add(step.path[0]);
        break;
      }
      case 'child-splice': {
        if (step.path.length === 0) return null;
        dirty.add(step.path[0]);
        break;
      }
      case 'root-write': {
        // Non-main root writes do not touch the main editable DOM.
        break;
      }
      default: {
        return null;
      }
    }
  }

  return dirty;
};

export const reconcileMountedCommit = (
  view: MountedViewController,
  commit: MountCommitLike,
  decorationDriver?: MountedDecorationDriver
): void => {
  // Unwrap span-fallback decorations before reading or patching leaf Text nodes
  // so typing/reconciliation never sees split text nodes or duplicates content.
  decorationDriver?.prepareForCommit?.();

  const { steps } = commit;
  const { children } = view.editor.read.value();
  let domChanged = false;
  let domStructureReplaced = false;

  if (!steps) {
    // Hydrated core commit (no KernelSteps; reconcile via commit.changes).
    if (commit.changes && !commit.changes.empty) {
      view.slotView.mountAll(children);
      domChanged = true;
      domStructureReplaced = true;
    }
  } else if (steps.length > 0) {
    if (steps.length === 1) {
      const s0 = steps[0];

      if (s0.kind === 'text-splice') {
        const nextSelForSplice =
          commit.selectionAfter !== undefined
            ? commit.selectionAfter
            : view.editor.read.selection.value();
        const outcome = tryFastTextSplice(view, s0, children, nextSelForSplice);

        if (outcome === 'patched' || outcome === 'unchanged') {
          domChanged = true;
        } else if (s0.path.length > 0 && s0.path[0] < children.length) {
          view.slotView.patchBlock(
            s0.path[0],
            children[s0.path[0]],
            SLOT_DIRTY_TEXT | SLOT_DIRTY_LAYOUT
          );
          domChanged = true;
          domStructureReplaced = true;
        }
      } else if (s0.kind === 'child-splice' && s0.path.length === 0) {
        // Top-level enter-split / backspace-merge / block insert-remove in O(1) DOM ops.
        // Leave domStructureReplaced=false so live-range-preserving splits/merges skip
        // redundant selection.collapse() when Blink's caret already matches nextSel.
        view.slotView.spliceBlocks(
          s0.index,
          s0.removed.length,
          s0.inserted,
          s0.removed
        );
        domChanged = true;
      } else if (
        s0.kind === 'child-splice' &&
        s0.path.length >= 1 &&
        s0.path[0] < children.length
      ) {
        // Intra-block splice (e.g. Cmd+B storedMarks leaf split or expanded mark toggle).
        view.slotView.patchBlock(
          s0.path[0],
          children[s0.path[0]],
          SLOT_DIRTY_TEXT | SLOT_DIRTY_MARKS | SLOT_DIRTY_LAYOUT
        );
        domChanged = true;
        domStructureReplaced = true;
      } else if (
        s0.kind === 'node-props' &&
        s0.path.length >= 1 &&
        s0.path[0] < children.length
      ) {
        view.slotView.patchBlock(
          s0.path[0],
          children[s0.path[0]],
          SLOT_DIRTY_MARKS | SLOT_DIRTY_ATTRS | SLOT_DIRTY_LAYOUT
        );
        domChanged = true;
        domStructureReplaced = true;
      } else if (s0.kind === 'replace-blocks' && s0.parentPath.length === 0) {
        view.slotView.spliceBlocks(
          s0.startBlock,
          s0.removed.length,
          s0.inserted
        );
        domChanged = true;
        domStructureReplaced = true;
      } else if (s0.kind === 'root-write') {
        // Non-main root write; main DOM untouched.
      } else {
        view.slotView.mountAll(children);
        domChanged = true;
        domStructureReplaced = true;
      }
    } else {
      // Multi-step commit (e.g. multi-leaf mark toggle or coalesced history batch).
      const dirtyBlocks = collectAffectedBlockIndices(steps);

      if (dirtyBlocks !== null) {
        for (const blockIdx of dirtyBlocks) {
          if (blockIdx >= 0 && blockIdx < children.length) {
            view.slotView.patchBlock(blockIdx, children[blockIdx]);
            domChanged = true;
            domStructureReplaced = true;
          }
        }
      } else {
        // Multi-step commits that mix root splices with intra-block steps shift block
        // indices mid-batch; remount cleanly so pre-splice indices never patch the wrong block.
        let allRootOnlySplices = steps.length <= 8;

        for (const st of steps) {
          if (
            !(
              (st.kind === 'child-splice' && st.path.length === 0) ||
              st.kind === 'root-write'
            )
          ) {
            allRootOnlySplices = false;
            break;
          }
        }

        if (allRootOnlySplices) {
          for (const st of steps) {
            if (st.kind === 'child-splice' && st.path.length === 0) {
              view.slotView.spliceBlocks(
                st.index,
                st.removed.length,
                st.inserted
              );
              domChanged = true;
              domStructureReplaced = true;
            }
          }
          if (view.slotView.getTotalCount() !== children.length) {
            view.slotView.mountAll(children);
            domChanged = true;
            domStructureReplaced = true;
          }
        } else {
          view.slotView.mountAll(children);
          domChanged = true;
          domStructureReplaced = true;
        }
      }
    }
  }

  if (domChanged && decorationDriver) {
    decorationDriver.sync(view.editable, view.editor, view);
  }

  // Sync DOM selection after DOM mutations or explicit model selection changes.
  // Only force selection rewrite when DOM nodes were replaced; in-place text edits
  // skip setBaseAndExtent() whenever Blink's caret already matches nextSel.
  if (domChanged || commit.selectionChanged) {
    const nextSel =
      commit.selectionAfter !== undefined
        ? commit.selectionAfter
        : view.editor.read.selection.value();

    view.syncDOMSelection(nextSel, domStructureReplaced);
  }
};
