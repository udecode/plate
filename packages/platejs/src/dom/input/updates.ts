import {
  type Commit,
  type Editor,
  type NodeKey,
  type Path,
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  pathEquals,
  diffChunkedLists,
} from '../../core';
import type {
  DOMSyncTrack,
  EditorDomElement,
  MountOptions,
  MountedBlockSlotView,
} from '../types';

const isPlainParaNode = (n: Descendant | null | undefined): string | null => {
  if (
    !n ||
    !isElementNode(n) ||
    (n.type !== 'paragraph' && n.type !== 'p') ||
    n.children.length !== 1 ||
    Object.keys(n).length !== 2
  ) {
    return null;
  }
  const ch = n.children[0];
  return isTextNode(ch) &&
    !ch.text.endsWith('\n') &&
    Object.keys(ch).length === 1
    ? ch.text
    : null;
};

const setPlainParaText = (
  doc: Document,
  el: EditorDomElement,
  txt: string
): void => {
  if (txt.length > 0) {
    const fc = el.firstChild;
    if (fc?.nodeType === 3) {
      if ((fc as globalThis.Text).data !== txt) {
        (fc as globalThis.Text).data = txt;
      }
      el.__edTextNode = fc as globalThis.Text;
    } else {
      const tn = doc.createTextNode(txt);
      el.replaceChildren(tn);
      el.__edTextNode = tn;
    }
  } else {
    el.replaceChildren(doc.createElement('br'));
    el.__edTextNode = undefined;
  }
};

/** Reuse native text edits and simple paragraph splits without traversing a widget tree. */
export function patchInputCommit(
  slotView: MountedBlockSlotView,
  editor: Editor,
  commit: Commit,
  root: string | undefined,
  resolveKey: (node: Descendant) => NodeKey,
  track: DOMSyncTrack,
  editable: HTMLElement,
  options: MountOptions,
  isNativeInsert: boolean,
  normalizeTargetRoot: (raw: unknown) => string | undefined
) {
  const doc = editable.ownerDocument;
  let skippedReconcile = false;
  if (
    !slotView.isVirtualized &&
    !commit.sessionSwapped &&
    !commit.kitChanged &&
    editor.kit.injects.length === 0
  ) {
    const syncSnap = (chunks: ReturnType<typeof editor.read.chunks>) => {
      slotView.setPrevSnapshot?.(
        chunks ? null : editor.read.children(root),
        chunks
      );
    };
    if (isNativeInsert) {
      let editPath: Path | undefined;
      for (const step of commit.steps) {
        if (step.kind !== 'spliceText') continue;
        const { path } = step;
        if (
          normalizeTargetRoot(step.root) !== root ||
          (path.length !== 2 && path.length !== 3) ||
          (editPath && !pathEquals(editPath, path))
        ) {
          editPath = undefined;
          break;
        }
        editPath = path;
      }
      if (editPath && editPath[0] >= 0) {
        const [p0, p1, p2] = editPath;
        const is2 = editPath.length === 2;
        const leafIdx = is2 ? p1 : p2;
        const blockEl = slotView.getBlockElement(p0);
        const nextBlock = editor.read.blockAt(p0, root);
        const prevBlock = blockEl?.__edNode;
        const wc = (
          blockEl as {
            readonly __edWidgetContent?: HTMLElement | null;
          } | null
        )?.__edWidgetContent;
        if (
          blockEl &&
          nextBlock &&
          isElementNode(nextBlock) &&
          prevBlock &&
          isElementNode(prevBlock) &&
          (!wc ||
            (prevBlock.type === nextBlock.type &&
              options.widgetHooks?.isCleanTextOnlyWidget?.(nextBlock) === true))
        ) {
          const el = is2
            ? blockEl
            : ((wc ?? blockEl).children[p1] as
                | (EditorDomElement & {
                    readonly __edWidgetContent?: HTMLElement | null;
                  })
                | undefined);
          const prevOwner = is2 ? prevBlock : prevBlock.children[p1];
          const nextOwner = is2 ? nextBlock : nextBlock.children[p1];
          const nextLeaf =
            nextOwner && isElementNode(nextOwner)
              ? nextOwner.children[leafIdx]
              : null;
          if (
            el &&
            (!el.__edNode || el.__edNode === prevOwner) &&
            (is2 || !el.__edWidgetContent) &&
            !el.hasAttribute('data-editor-decorated-block') &&
            prevOwner &&
            isElementNode(prevOwner) &&
            nextOwner &&
            isElementNode(nextOwner) &&
            prevOwner.children.length === nextOwner.children.length &&
            nextLeaf &&
            isTextNode(nextLeaf) &&
            nextLeaf.text.length > 0
          ) {
            const singleLeaf = nextOwner.children.length === 1;
            let tn: globalThis.Text | null =
              track.node?.nodeType === 3 && el.contains(track.node)
                ? (track.node as globalThis.Text)
                : singleLeaf && el.__edTextNode && el.contains(el.__edTextNode)
                  ? el.__edTextNode
                  : null;
            if (!tn) {
              const hostEl = is2 && wc ? wc : el;
              let c: Node | null = singleLeaf
                ? hostEl
                : hostEl.childNodes.length === nextOwner.children.length
                  ? hostEl.childNodes[leafIdx]
                  : null;
              while (c?.nodeType === 1 && c.childNodes.length === 1) {
                c = c.firstChild;
              }
              if (c?.nodeType === 3) tn = c as globalThis.Text;
            }
            if (tn?.data === nextLeaf.text) {
              el.__edNode = nextOwner;
              if (singleLeaf) el.__edTextNode = tn;
              blockEl.__edNode = nextBlock;
              syncSnap(editor.read.chunks(root));
              skippedReconcile = true;
            }
          }
        }
      }
    }
    if (
      !skippedReconcile &&
      !options.domSpec?.element &&
      !options.domSpec?.leaf &&
      !options.domSpec?.decorateTextLeaf &&
      !editor.kit.domLeafSpecs.length &&
      !editor.kit.slots.get('wrapNodeChildren')?.length
    ) {
      const prevChunks = slotView.getPrevChunks?.() ?? null;
      const nextChunks = editor.read.chunks(root);
      if (prevChunks && nextChunks) {
        const diff = diffChunkedLists(prevChunks, nextChunks);
        if (!diff) {
          skippedReconcile = true;
        } else {
          const oldSpan = diff.prevEnd - diff.start;
          const newSpan = diff.nextEnd - diff.start;
          const p0 = diff.start;
          const isWidgetEl = (n: ElementNode, idx: number): boolean =>
            Boolean(
              options.widgetHooks?.isWidgetElement?.(n, [idx]) ||
              options.widgetHooks?.widgetTypes?.()?.has(n.type)
            );
          if (
            ((oldSpan === 1 && (newSpan === 1 || newSpan === 2)) ||
              (oldSpan === 2 && newSpan === 1)) &&
            !slotView.isPinned?.(p0, 'composition') &&
            editable.children.length === slotView.getMountedCount()
          ) {
            const b0 = slotView.getBlockElement(p0);
            const n0 = editor.read.blockAt(p0, root);
            const t0 = isPlainParaNode(n0);
            const k0 =
              b0?.__edKey ??
              (b0?.__edNode !== undefined
                ? resolveKey(b0.__edNode)
                : undefined);
            if (
              b0 &&
              n0 &&
              t0 !== null &&
              isElementNode(n0) &&
              !editor.kit.domElementSpecs.has(n0.type) &&
              k0 !== undefined &&
              k0 === resolveKey(n0) &&
              !b0.hasAttribute('data-editor-decorated-block') &&
              !(b0 as { readonly __edWidgetContent?: HTMLElement | null })
                .__edWidgetContent &&
              !isWidgetEl(n0, p0) &&
              isPlainParaNode(b0.__edNode) !== null &&
              (b0.childNodes.length === 0 ||
                (b0.childNodes.length === 1 &&
                  (b0.firstChild?.nodeType === 3 ||
                    (b0.firstChild as Element | null)?.tagName === 'BR')))
            ) {
              const finishPlain = (
                focusEl: EditorDomElement,
                structural: boolean
              ) => {
                setPlainParaText(doc, b0, t0);
                b0.__edNode = n0;
                b0.__edBlockIdx = p0;
                syncSnap(nextChunks);
                track.node = focusEl.__edTextNode ?? focusEl;
                track.written = true;
                if (structural) track.structural = true;
                skippedReconcile = true;
              };
              if (oldSpan === 1 && newSpan === 1) {
                finishPlain(b0, false);
              } else if (oldSpan === 1) {
                const n1 = editor.read.blockAt(p0 + 1, root);
                const t1 = isPlainParaNode(n1);
                if (
                  n1 &&
                  t1 !== null &&
                  isElementNode(n1) &&
                  n1.type === n0.type &&
                  !isWidgetEl(n1, p0 + 1)
                ) {
                  const pEl = b0.cloneNode(false) as EditorDomElement;
                  const k1 = resolveKey(n1);
                  pEl.setAttribute('data-editor-node-key', String(k1));
                  setPlainParaText(doc, pEl, t1);
                  pEl.__edNode = n1;
                  pEl.__edBlockIdx = p0 + 1;
                  pEl.__edKey = k1;
                  b0.after(pEl);
                  finishPlain(pEl, true);
                }
              } else {
                const b1 = slotView.getBlockElement(p0 + 1);
                if (
                  b1 &&
                  b0.nextElementSibling === b1 &&
                  !(b1 as { readonly __edWidgetContent?: HTMLElement | null })
                    .__edWidgetContent &&
                  (slotView.getActiveHoles?.().size ?? 0) === 0
                ) {
                  b1.remove();
                  finishPlain(b0, true);
                }
              }
            }
          }
        }
      }
    }
  }

  return skippedReconcile;
}
