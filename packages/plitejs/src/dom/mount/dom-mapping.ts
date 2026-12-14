import type {
  AnyEditor,
  Descendant,
  Element,
  NodeKey,
  Path,
  Point,
  Selection,
  Text,
} from '../../interfaces';
import { SelectionApi } from '../../interfaces/selection';
import type { MountedDOMViewBridge } from '../../kernel/editor-kernel';
import {
  getDefaultView,
  getSelection,
  isDOMElement,
  isDOMNode,
  isDOMText,
} from '../utils/dom';
import {
  createBlockElementFromHtml,
  createBlocksFragmentFromHtml,
  renderDocumentHtml,
  sanitizeTag,
} from './html-render';
import {
  clearMountedDOMSelection,
  getMountedSelection,
  writeMountedDOMSelection,
} from './mounted-selection-writes';
import {
  type DOMSpec,
  type MountedBlockSlotView,
  type MountedViewController,
  type MountedWidgetHoleHooks,
  type EditorDomElement,
  SLOT_DIRTY_ALL,
  SLOT_DIRTY_ATTRS,
  SLOT_DIRTY_LAYOUT,
  SLOT_DIRTY_TEXT,
  SLOT_DIRTY_WIDGET,
  type TextNodeDom,
} from './types';

const ZWS = '\uFEFF';

const isEl = (n: unknown): n is Element =>
  typeof n === 'object' && n !== null && Array.isArray((n as Element).children);

const isTx = (n: unknown): n is Text =>
  typeof n === 'object' && n !== null && typeof (n as Text).text === 'string';

const unwrapContentRoot = (el: HTMLElement): HTMLElement => {
  const customRoot = (el as EditorDomElement).__edContentRoot;
  let cur: HTMLElement =
    customRoot && el.contains(customRoot) ? customRoot : el;

  while (
    cur.childNodes.length === 1 &&
    cur.firstChild &&
    cur.firstChild.nodeType === 1 &&
    (cur.firstChild as HTMLElement).getAttribute('data-editor-wrapper') ===
      'true'
  ) {
    cur = cur.firstChild as HTMLElement;
  }

  return cur;
};

const findFirstTextNode = (node: Node): TextNodeDom | null => {
  if (node.nodeType === 3) return node as TextNodeDom;
  for (const child of node.childNodes) {
    const found = findFirstTextNode(child);

    if (found) return found;
  }

  return null;
};

const isLinearWidgetBlock = (
  node: Descendant,
  index: number,
  domSpec?: DOMSpec,
  widgetHooks?: MountedWidgetHoleHooks
): boolean => {
  if (widgetHooks?.isWidgetBlock?.(node, index)) return true;
  if (domSpec?.element && isEl(node)) {
    return domSpec.element(node, [index]).widget === true;
  }

  return false;
};

const EMPTY_MARKS: Readonly<Record<string, unknown>> = Object.freeze({});

const hasTextMarks = (leaf: Text): boolean => {
  for (const k in leaf) {
    if (k !== 'text' && (leaf as Record<string, unknown>)[k] !== undefined) {
      return true;
    }
  }

  return false;
};

const isBareLeafSpec = (
  domSpec: DOMSpec | undefined,
  leaf: Text,
  blockIdx: number
): boolean => {
  if (!domSpec?.leaf) return true;
  const spec = domSpec.leaf(EMPTY_MARKS, leaf, [blockIdx, 0]);

  return (
    (!spec.tags || spec.tags.length === 0) &&
    !spec.attrs &&
    !spec.className &&
    !spec.style
  );
};

const resolveSimpleBlockTag = (
  node: Descendant,
  index: number,
  domSpec?: DOMSpec
): string | null => {
  if (!isEl(node)) return null;
  if (domSpec?.element) {
    const spec = domSpec.element(node, [index]);

    if (
      spec.attrs ||
      spec.className ||
      spec.style ||
      spec.wrappers?.length ||
      spec.void ||
      spec.widget
    ) {
      return null;
    }

    return sanitizeTag(spec.tag, 'p');
  }
  const t = (node as Record<string, unknown>).type;

  if (t === 'paragraph' || t === 'p' || t === undefined) return 'p';
  if (t === 'blockquote') return 'blockquote';
  if (t === 'heading') {
    const lvl = Math.min(
      6,
      Math.max(1, Number((node as Record<string, unknown>).level) || 1)
    );

    return `h${lvl}`;
  }
  if (
    t === 'h1' ||
    t === 'h2' ||
    t === 'h3' ||
    t === 'h4' ||
    t === 'h5' ||
    t === 'h6'
  ) {
    return t;
  }

  return null;
};

const createFastBlockElement = (
  doc: Document,
  node: Descendant,
  index: number,
  domSpec?: DOMSpec
): EditorDomElement => {
  const tag = resolveSimpleBlockTag(node, index, domSpec);

  if (
    tag !== null &&
    isEl(node) &&
    node.children.length === 1 &&
    isTx(node.children[0]) &&
    !hasTextMarks(node.children[0]) &&
    isBareLeafSpec(domSpec, node.children[0], index)
  ) {
    const el = doc.createElement(tag) as EditorDomElement;

    el.setAttribute('data-editor-node', 'element');
    const txt = node.children[0].text;

    if (txt.length > 0) {
      const tn = doc.createTextNode(txt) as TextNodeDom;

      el.appendChild(tn);
      el.__edTextNode = tn;
    } else {
      const br = doc.createElement('br');

      br.setAttribute('data-editor-break', 'true');
      el.appendChild(br);
    }

    return el;
  }

  return createBlockElementFromHtml(doc, node, index, domSpec);
};

const sameTrailingChildren = (
  nextBlock: Element,
  prevBlock: Descendant | undefined
): boolean => {
  if (nextBlock.children.length === 1) return true;
  if (!prevBlock || !isEl(prevBlock)) return false;
  const len = nextBlock.children.length;

  if (prevBlock.children.length !== len) return false;
  for (let i = 1; i < len; i += 1) {
    if (nextBlock.children[i] !== prevBlock.children[i]) return false;
  }

  return true;
};

const tryPatchSimpleBlockInPlace = (
  el: EditorDomElement,
  node: Descendant,
  index: number,
  domSpec?: DOMSpec,
  widgetHooks?: MountedWidgetHoleHooks
): boolean => {
  if (
    el.__edIsWidget ||
    isLinearWidgetBlock(node, index, domSpec, widgetHooks)
  ) {
    return false;
  }
  const tag = resolveSimpleBlockTag(node, index, domSpec);

  if (
    tag === null ||
    el.tagName.toLowerCase() !== tag ||
    el.attributes.length !== 1 ||
    el.getAttribute('data-editor-node') !== 'element'
  ) {
    return false;
  }
  if (
    !isEl(node) ||
    node.children.length !== 1 ||
    !isTx(node.children[0]) ||
    hasTextMarks(node.children[0]) ||
    !isBareLeafSpec(domSpec, node.children[0], index)
  ) {
    return false;
  }

  const nextText = node.children[0].text;
  const kids = el.childNodes;

  if (kids.length !== 1) return false;
  const first = kids[0];

  if (nextText.length > 0) {
    if (first.nodeType === 3) {
      const tn = first as TextNodeDom;
      const cur = tn.data;

      if (cur !== nextText) {
        if (cur === ZWS) {
          tn.replaceData(0, cur.length, nextText);
        } else if (cur.startsWith(nextText)) {
          // Exact enter-split left-half truncation in place.
          tn.replaceData(nextText.length, cur.length - nextText.length, '');
        } else if (nextText.startsWith(cur)) {
          // Exact backspace-merge suffix append in place.
          tn.replaceData(cur.length, 0, nextText.slice(cur.length));
        } else {
          tn.data = nextText;
        }
      }
      el.__edTextNode = tn;
      el.__edNode = node;
      el.__edBlockIdx = index;

      return true;
    }
    if (
      first.nodeType === 1 &&
      (first as HTMLElement).getAttribute('data-editor-break') === 'true'
    ) {
      const tn = el.ownerDocument.createTextNode(nextText) as TextNodeDom;

      (first as HTMLElement).replaceWith(tn);
      el.__edTextNode = tn;
      el.__edNode = node;
      el.__edBlockIdx = index;

      return true;
    }

    return false;
  }

  // Empty block (`nextText.length === 0`)
  if (
    first.nodeType === 1 &&
    (first as HTMLElement).getAttribute('data-editor-break') === 'true'
  ) {
    el.__edTextNode = undefined;
    el.__edNode = node;
    el.__edBlockIdx = index;

    return true;
  }
  if (first.nodeType === 3) {
    const br = el.ownerDocument.createElement('br');

    br.setAttribute('data-editor-break', 'true');
    (first as globalThis.Text).replaceWith(br);
    el.__edTextNode = undefined;
    el.__edNode = node;
    el.__edBlockIdx = index;

    return true;
  }

  return false;
};

/**
 * Default non-virtualized slot view over direct children of `editable`.
 * Uses a lazily materialized dense `blockEls` array (zero mount tax, O(1) index
 * lookup, zero live `HTMLCollection` or `previousElementSibling` walks) and
 * in-place block reuse on compatible split/merge/patch commits.
 */
export const createLinearSlotView = (
  editable: HTMLElement,
  domSpec?: DOMSpec,
  widgetHooks?: MountedWidgetHoleHooks
): MountedBlockSlotView => {
  const mountedWidgets = new Map<
    EditorDomElement,
    { blockIndex: number; contentDOM: HTMLElement; node: Descendant }
  >();
  let blockEls: EditorDomElement[] | null = null;
  let totalCount = 0;

  const ensureBlockEls = (): EditorDomElement[] => {
    if (blockEls !== null) return blockEls;
    const arr = new Array<EditorDomElement>(totalCount);
    let cur = editable.firstElementChild as EditorDomElement | null;
    let i = 0;

    while (cur) {
      cur.__edBlockIdx = i;
      arr[i] = cur;
      i += 1;
      cur = cur.nextElementSibling as EditorDomElement | null;
    }
    arr.length = i;
    totalCount = i;
    blockEls = arr;

    return arr;
  };

  const mountWidgetIfNeeded = (
    el: EditorDomElement,
    index: number,
    node: Descendant,
    dirtyFlags: number
  ): void => {
    if (
      !widgetHooks ||
      !isLinearWidgetBlock(node, index, domSpec, widgetHooks)
    ) {
      return;
    }
    const hole =
      (el.querySelector(
        '[data-editor-content-dom="true"]'
      ) as HTMLElement | null) ?? el;

    el.__edIsWidget = true;
    const customHole = widgetHooks.onMountWidgetSlot?.({
      blockIndex: index,
      contentDOM: hole,
      dirtyFlags: dirtyFlags | SLOT_DIRTY_WIDGET,
      element: el,
      node,
    });
    const resolvedHole = customHole ?? hole;

    if (resolvedHole !== el) {
      el.__edContentRoot = resolvedHole;
    }
    mountedWidgets.set(el, {
      blockIndex: index,
      contentDOM: resolvedHole,
      node,
    });
  };

  const unmountWidgetEl = (el: EditorDomElement): void => {
    const info = mountedWidgets.get(el);

    if (!info) return;
    mountedWidgets.delete(el);
    el.__edIsWidget = false;
    el.__edContentRoot = undefined;
    widgetHooks?.onUnmountWidgetSlot?.({
      blockIndex: info.blockIndex,
      element: el,
      node: info.node,
    });
  };

  const unmountAllWidgets = (): void => {
    if (mountedWidgets.size === 0) return;
    for (const [el, info] of mountedWidgets) {
      el.__edIsWidget = false;
      el.__edContentRoot = undefined;
      widgetHooks?.onUnmountWidgetSlot?.({
        blockIndex: info.blockIndex,
        element: el,
        node: info.node,
      });
    }
    mountedWidgets.clear();
  };

  return {
    destroy: () => {
      unmountAllWidgets();
      blockEls = null;
      totalCount = 0;
    },
    ensureBlockMounted: (index: number): EditorDomElement | null => {
      const els = ensureBlockEls();

      if (index < 0 || index >= els.length) return null;

      return els[index] ?? null;
    },
    getBlockElement: (index: number): EditorDomElement | null => {
      const els = ensureBlockEls();

      if (index < 0 || index >= els.length) return null;

      return els[index] ?? null;
    },
    getBlockIndex: (el: HTMLElement): number => {
      const ext = el as EditorDomElement;
      const els = ensureBlockEls();
      const cached = ext.__edBlockIdx;

      if (
        cached !== undefined &&
        cached >= 0 &&
        cached < els.length &&
        els[cached] === ext
      ) {
        return cached;
      }
      const found = els.indexOf(ext);

      if (found !== -1) {
        ext.__edBlockIdx = found;
      }

      return found;
    },
    getMountedCount: () => (blockEls !== null ? blockEls.length : totalCount),
    getTotalCount: () => (blockEls !== null ? blockEls.length : totalCount),
    isVirtualized: false,
    mountAll: (children: readonly Descendant[]) => {
      unmountAllWidgets();
      editable.innerHTML = renderDocumentHtml(children, domSpec);
      totalCount = children.length;
      blockEls = null;
      if (widgetHooks) {
        const els = ensureBlockEls();

        for (let i = 0; i < children.length; i += 1) {
          const el = els[i];

          if (el) mountWidgetIfNeeded(el, i, children[i], SLOT_DIRTY_ALL);
        }
      }
    },
    patchBlock: (
      index: number,
      node: Descendant,
      dirtyFlags = SLOT_DIRTY_TEXT | SLOT_DIRTY_ATTRS | SLOT_DIRTY_LAYOUT
    ) => {
      const doc = editable.ownerDocument;
      const els = ensureBlockEls();
      const existing = els[index];

      const existingWidgetInfo = existing
        ? mountedWidgets.get(existing)
        : undefined;

      if (
        existing &&
        existingWidgetInfo &&
        isLinearWidgetBlock(node, index, domSpec, widgetHooks)
      ) {
        const info = existingWidgetInfo;

        info.blockIndex = index;
        info.node = node;
        existing.__edBlockIdx = index;
        existing.__edNode = node;
        existing.__edDirtyFlags = dirtyFlags;
        widgetHooks?.onUpdateWidgetSlot?.({
          blockIndex: index,
          contentDOM: info.contentDOM,
          dirtyFlags,
          element: existing,
          node,
        });

        return;
      }
      if (
        existing &&
        tryPatchSimpleBlockInPlace(existing, node, index, domSpec, widgetHooks)
      ) {
        existing.__edDirtyFlags = dirtyFlags;

        return;
      }
      if (existing) unmountWidgetEl(existing);
      const nextEl = createFastBlockElement(doc, node, index, domSpec);

      nextEl.__edBlockIdx = index;
      nextEl.__edNode = node;
      nextEl.__edDirtyFlags = dirtyFlags;
      if (existing) {
        existing.replaceWith(nextEl);
        els[index] = nextEl;
      } else {
        editable.appendChild(nextEl);
        els.push(nextEl);
        totalCount = els.length;
      }
      mountWidgetIfNeeded(nextEl, index, node, dirtyFlags);
    },
    spliceBlocks: (
      index: number,
      deleteCount: number,
      inserted: readonly Descendant[],
      removed?: readonly Descendant[]
    ) => {
      const doc = editable.ownerDocument;
      const els = ensureBlockEls();
      const clampedIndex = Math.max(0, Math.min(index, els.length));
      const del = Math.max(0, Math.min(deleteCount, els.length - clampedIndex));

      // Fast in-place enter-split: prefer keeping the caret-holding block as the
      // surviving right sibling so `replaceData(0, splitOff, '')` shifts Blink's
      // live caret to `(tn, 0)` in C++ without calling `selection.collapse()`.
      if (del === 1 && inserted.length === 2) {
        const existingEl = els[clampedIndex];

        if (existingEl) {
          const rightNode = inserted[1];
          const prevNode = removed?.[0] ?? existingEl.__edNode;
          const rightTag = resolveSimpleBlockTag(
            rightNode,
            clampedIndex + 1,
            domSpec
          );

          if (
            rightTag !== null &&
            !existingEl.__edIsWidget &&
            !isLinearWidgetBlock(
              rightNode,
              clampedIndex + 1,
              domSpec,
              widgetHooks
            ) &&
            existingEl.tagName.toLowerCase() === rightTag &&
            existingEl.attributes.length === 1 &&
            existingEl.getAttribute('data-editor-node') === 'element' &&
            existingEl.firstChild?.nodeType === 3 &&
            existingEl.firstChild.nextSibling?.nodeType !== 3 &&
            isEl(rightNode) &&
            rightNode.children.length >= 1 &&
            isTx(rightNode.children[0]) &&
            rightNode.children[0].text.length > 0 &&
            !hasTextMarks(rightNode.children[0]) &&
            isBareLeafSpec(domSpec, rightNode.children[0], clampedIndex + 1) &&
            (rightNode.children.length === 1
              ? existingEl.childNodes.length === 1
              : sameTrailingChildren(rightNode, prevNode))
          ) {
            const tn = existingEl.firstChild as TextNodeDom;
            const cur = tn.data;
            const rightText = rightNode.children[0].text;
            const splitOff = cur.length - rightText.length;

            if (splitOff > 0 && cur.endsWith(rightText)) {
              const root = editable.getRootNode?.();
              const tree =
                root && (root.nodeType === 9 || root.nodeType === 11)
                  ? (root as Document | ShadowRoot)
                  : doc;
              const domSel = getMountedSelection(tree);

              if (
                domSel &&
                domSel.isCollapsed &&
                domSel.anchorNode === tn &&
                domSel.anchorOffset === splitOff
              ) {
                const leftEl = createFastBlockElement(
                  doc,
                  inserted[0],
                  clampedIndex,
                  domSpec
                );

                leftEl.__edBlockIdx = clampedIndex;
                leftEl.__edNode = inserted[0];
                existingEl.before(leftEl);
                tn.replaceData(0, splitOff, '');
                existingEl.__edTextNode =
                  rightNode.children.length === 1 ? tn : undefined;
                existingEl.__edNode = rightNode;
                existingEl.__edBlockIdx = clampedIndex + 1;
                els.splice(clampedIndex, 0, leftEl);
                totalCount = els.length;
                mountWidgetIfNeeded(
                  leftEl,
                  clampedIndex,
                  inserted[0],
                  SLOT_DIRTY_ALL
                );

                return;
              }
            }
          }

          if (
            tryPatchSimpleBlockInPlace(
              existingEl,
              inserted[0],
              clampedIndex,
              domSpec,
              widgetHooks
            )
          ) {
            const rightEl = createFastBlockElement(
              doc,
              inserted[1],
              clampedIndex + 1,
              domSpec
            );

            rightEl.__edBlockIdx = clampedIndex + 1;
            rightEl.__edNode = inserted[1];
            existingEl.after(rightEl);
            els.splice(clampedIndex + 1, 0, rightEl);
            totalCount = els.length;
            mountWidgetIfNeeded(
              rightEl,
              clampedIndex + 1,
              inserted[1],
              SLOT_DIRTY_ALL
            );

            return;
          }
        }
      }

      // Fast in-place backspace-merge: prefer keeping the caret-holding right block
      // and merging the left prefix via `before() + normalize()` so Blink's live
      // caret shifts from `(rightTn, 0)` to `(mergedTn, prefixLen)` without
      // calling `selection.collapse()`.
      if (del === 2 && inserted.length === 1) {
        const leftEl = els[clampedIndex];
        const rightEl = els[clampedIndex + 1];

        if (leftEl && rightEl) {
          const mergedNode = inserted[0];
          const prevRight = removed?.[1] ?? rightEl.__edNode;
          const mergedTag = resolveSimpleBlockTag(
            mergedNode,
            clampedIndex,
            domSpec
          );

          if (
            mergedTag !== null &&
            !rightEl.__edIsWidget &&
            !isLinearWidgetBlock(
              mergedNode,
              clampedIndex,
              domSpec,
              widgetHooks
            ) &&
            rightEl.tagName.toLowerCase() === mergedTag &&
            rightEl.attributes.length === 1 &&
            rightEl.getAttribute('data-editor-node') === 'element' &&
            rightEl.firstChild?.nodeType === 3 &&
            rightEl.firstChild.nextSibling?.nodeType !== 3 &&
            isEl(mergedNode) &&
            mergedNode.children.length >= 1 &&
            isTx(mergedNode.children[0]) &&
            mergedNode.children[0].text.length > 0 &&
            !hasTextMarks(mergedNode.children[0]) &&
            isBareLeafSpec(domSpec, mergedNode.children[0], clampedIndex) &&
            (mergedNode.children.length === 1
              ? rightEl.childNodes.length === 1
              : sameTrailingChildren(mergedNode, prevRight))
          ) {
            const rightTn = rightEl.firstChild as TextNodeDom;
            const rightText = rightTn.data;
            const mergedText = mergedNode.children[0].text;
            const prefixLen = mergedText.length - rightText.length;

            if (prefixLen > 0 && mergedText.endsWith(rightText)) {
              const root = editable.getRootNode?.();
              const tree =
                root && (root.nodeType === 9 || root.nodeType === 11)
                  ? (root as Document | ShadowRoot)
                  : doc;
              const domSel = getMountedSelection(tree);

              if (
                domSel &&
                domSel.isCollapsed &&
                domSel.anchorNode === rightTn &&
                domSel.anchorOffset === 0
              ) {
                const prefixText = mergedText.slice(0, prefixLen);
                const leftFirst = leftEl.firstChild;
                const prefixNode =
                  leftEl.childNodes.length === 1 &&
                  leftFirst &&
                  leftFirst.nodeType === 3 &&
                  (leftFirst as globalThis.Text).data === prefixText
                    ? (leftFirst as TextNodeDom)
                    : (doc.createTextNode(prefixText) as TextNodeDom);

                rightTn.before(prefixNode);
                rightEl.normalize();

                unmountWidgetEl(leftEl);
                leftEl.remove();
                rightEl.__edTextNode =
                  mergedNode.children.length === 1 ? prefixNode : undefined;
                rightEl.__edNode = mergedNode;
                rightEl.__edBlockIdx = clampedIndex;
                els.splice(clampedIndex, 1);
                totalCount = els.length;

                return;
              }
            }
          }

          if (
            tryPatchSimpleBlockInPlace(
              leftEl,
              inserted[0],
              clampedIndex,
              domSpec,
              widgetHooks
            )
          ) {
            unmountWidgetEl(rightEl);
            rightEl.remove();
            els.splice(clampedIndex + 1, 1);
            totalCount = els.length;

            return;
          }
        }
      }

      const anchor = els[clampedIndex + del] ?? null;

      for (let i = 0; i < del; i += 1) {
        const target = els[clampedIndex + i];

        if (target) {
          unmountWidgetEl(target);
          target.remove();
        }
      }

      if (inserted.length === 0) {
        if (del > 0) {
          els.splice(clampedIndex, del);
          totalCount = els.length;
        }

        return;
      }

      if (inserted.length === 1) {
        const el = createFastBlockElement(
          doc,
          inserted[0],
          clampedIndex,
          domSpec
        );

        el.__edBlockIdx = clampedIndex;
        el.__edNode = inserted[0];
        if (anchor) anchor.before(el);
        else editable.append(el);
        els.splice(clampedIndex, del, el);
        totalCount = els.length;
        mountWidgetIfNeeded(el, clampedIndex, inserted[0], SLOT_DIRTY_ALL);
      } else {
        const frag = createBlocksFragmentFromHtml(
          doc,
          inserted,
          clampedIndex,
          domSpec
        );
        const added: EditorDomElement[] = [];
        let cur = frag.firstElementChild as EditorDomElement | null;
        let idx = clampedIndex;

        while (cur) {
          cur.__edBlockIdx = idx;
          cur.__edNode = inserted[idx - clampedIndex];
          added.push(cur);
          idx += 1;
          cur = cur.nextElementSibling as EditorDomElement | null;
        }
        if (anchor) anchor.before(frag);
        else editable.append(frag);
        els.splice(clampedIndex, del, ...added);
        totalCount = els.length;
        if (widgetHooks) {
          for (let i = 0; i < added.length; i += 1) {
            mountWidgetIfNeeded(
              added[i],
              clampedIndex + i,
              inserted[i],
              SLOT_DIRTY_ALL
            );
          }
        }
      }
    },
  };
};

const getTopLevelBlockFromNode = (
  editable: HTMLElement,
  node: Node | null
): EditorDomElement | null => {
  let cur: Node | null = node;

  while (cur && cur !== editable) {
    const parent = cur.parentNode;

    if (cur.nodeType === 1) {
      if (parent === editable) {
        // Toroidal slot wrapper `<div data-editor-slot="true">` holds the block as firstElementChild.
        const el = cur as HTMLElement;

        if (el.getAttribute('data-editor-slot') === 'true') {
          return (el.firstElementChild as EditorDomElement | null) ?? null;
        }

        return el;
      }
      if (
        parent &&
        parent.nodeType === 1 &&
        parent.parentNode === editable &&
        (parent as HTMLElement).getAttribute('data-editor-slot') === 'true'
      ) {
        return cur as EditorDomElement;
      }
    }
    cur = parent;
  }

  return null;
};

const getModelAtPath = (
  children: readonly Descendant[],
  path: readonly number[]
): Descendant | null => {
  let list: readonly Descendant[] = children;
  let cur: Descendant | null = null;

  for (let i = 0; i < path.length; i += 1) {
    const idx = path[i];

    if (idx < 0 || idx >= list.length) return null;
    cur = list[idx];
    if (i < path.length - 1) {
      if (!isEl(cur)) return null;
      list = cur.children;
    }
  }

  return cur;
};

const hydrateBlockLazy = (
  editor: AnyEditor,
  blockEl: EditorDomElement,
  blockIdx: number,
  stampKeyAttr: boolean
): NodeKey | null => {
  const { children } = editor.read.value();
  const node = children[blockIdx];

  if (!node) return null;
  blockEl.__edBlockIdx = blockIdx;
  blockEl.__edNode = node;
  if (!stampKeyAttr && !blockEl.__edKey) return null;
  const key = editor.key([blockIdx]);

  if (key) {
    blockEl.__edKey = key;
    if (stampKeyAttr && blockEl.getAttribute('data-editor-node-key') !== key) {
      blockEl.setAttribute('data-editor-node-key', key);
    }
  }

  return key;
};

export const resolveLeafTextNode = (
  blockEl: EditorDomElement,
  block: Descendant,
  subPath: readonly number[]
): TextNodeDom | null => {
  if (!isEl(block) || subPath.length === 0) return null;

  // Ultra-fast O(1) path for standard single-leaf blocks (cached lazily on touch).
  if (
    subPath.length === 1 &&
    subPath[0] === 0 &&
    block.children.length === 1 &&
    blockEl.__edTextNode &&
    blockEl.__edTextNode.isConnected &&
    blockEl.contains(blockEl.__edTextNode)
  ) {
    return blockEl.__edTextNode;
  }

  let curEl: HTMLElement = unwrapContentRoot(blockEl);
  let curModel: Element = block;

  for (let depth = 0; depth < subPath.length - 1; depth += 1) {
    const childIdx = subPath[depth];
    const nextModel = curModel.children[childIdx];

    if (!nextModel || !isEl(nextModel)) return null;
    const childEl = curEl.children[childIdx] as HTMLElement | undefined;

    if (!childEl) return null;
    curEl = unwrapContentRoot(childEl);
    curModel = nextModel;
  }

  const leafIdx = subPath.at(-1) ?? 0;
  const leafDom = curEl.childNodes[leafIdx];

  if (!leafDom) return null;
  if (
    leafDom.nodeType === 1 &&
    (leafDom as HTMLElement).getAttribute('data-editor-break') === 'true'
  ) {
    return null;
  }
  const tn = findFirstTextNode(leafDom);

  if (
    tn &&
    subPath.length === 1 &&
    subPath[0] === 0 &&
    block.children.length === 1
  ) {
    blockEl.__edTextNode = tn;
  }

  return tn;
};

export const createMountedViewController = (
  editable: HTMLElement,
  editor: AnyEditor,
  slotView: MountedBlockSlotView,
  onSyncGuard: (syncing: boolean) => void
): {
  bridge: MountedDOMViewBridge;
  controller: MountedViewController;
} => {
  const resolveBlockIndex = (node: Node | null): number => {
    const blockEl = getTopLevelBlockFromNode(editable, node);

    return blockEl ? slotView.getBlockIndex(blockEl) : -1;
  };

  const toDOMNode = (
    nodeOrPath: Descendant | readonly number[]
  ): HTMLElement | null => {
    const path = Array.isArray(nodeOrPath)
      ? (nodeOrPath as readonly number[])
      : (() => {
          const k = editor.read((s) => s.key(nodeOrPath as Descendant));

          return k ? (editor.read((s) => s.nodes.path(k)) ?? null) : null;
        })();

    if (!path) return null;
    if (path.length === 0) return editable;
    const blockEl =
      slotView.getBlockElement(path[0]) ??
      slotView.ensureBlockMounted?.(path[0]) ??
      null;

    if (!blockEl) return null;
    hydrateBlockLazy(editor, blockEl, path[0], false);
    if (path.length === 1) return blockEl;

    const { children } = editor.read.value();
    const block = children[path[0]];

    if (!block || !isEl(block)) return blockEl;
    let curEl: HTMLElement = unwrapContentRoot(blockEl);
    let curModel: Element = block;

    for (let i = 1; i < path.length; i += 1) {
      const idx = path[i];
      const nextModel = curModel.children[idx];

      if (!nextModel) return curEl;
      if (isTx(nextModel)) {
        const childDom = curEl.childNodes[idx];

        return childDom && childDom.nodeType === 1
          ? (childDom as HTMLElement)
          : curEl;
      }
      const nextEl = curEl.children[idx] as HTMLElement | undefined;

      if (!nextEl) return curEl;
      curEl = i < path.length - 1 ? unwrapContentRoot(nextEl) : nextEl;
      curModel = nextModel;
    }

    return curEl;
  };

  const toDOMPoint = (point: Point): readonly [Node, number] | null => {
    const { path } = point;

    if (path.length === 0) return [editable, 0];
    const blockIdx = path[0];
    const blockEl =
      slotView.getBlockElement(blockIdx) ??
      slotView.ensureBlockMounted?.(blockIdx) ??
      null;

    if (!blockEl) return null;
    const { children } = editor.read.value();
    const block = children[blockIdx];

    if (!block || !isEl(block)) return null;

    if (path.length === 1) {
      const tn = findFirstTextNode(blockEl);

      return tn ? [tn, Math.min(point.offset, tn.data.length)] : [blockEl, 0];
    }

    const subPath = path.slice(1);
    const tn = resolveLeafTextNode(blockEl, block, subPath);

    if (tn) {
      const len = tn.data === ZWS ? 0 : tn.data.length;

      return [tn, Math.max(0, Math.min(point.offset, len))];
    }

    // Empty block with <br data-editor-break="true">
    let curEl: HTMLElement = unwrapContentRoot(blockEl);

    for (let i = 1; i < path.length - 1; i += 1) {
      const childEl = curEl.children[path[i]] as HTMLElement | undefined;

      if (!childEl) break;
      curEl = unwrapContentRoot(childEl);
    }

    return [curEl, 0];
  };

  const toEditorPoint = (domNode: Node, domOffset: number): Point | null => {
    if (!editable.contains(domNode) && domNode !== editable) return null;
    const { children } = editor.read.value();

    if (children.length === 0) return null;

    if (domNode === editable) {
      const clampedIdx = Math.max(0, Math.min(domOffset, children.length - 1));
      const leafPath = findFirstLeafPath(children[clampedIdx], [clampedIdx]);

      return leafPath ? { offset: 0, path: leafPath } : null;
    }

    const blockEl = getTopLevelBlockFromNode(editable, domNode);

    if (!blockEl) return null;
    const blockIdx = slotView.getBlockIndex(blockEl);
    const block = children[blockIdx];

    if (!block || !isEl(block)) return null;
    hydrateBlockLazy(editor, blockEl, blockIdx, false);

    // Collect nested model-element ancestry between blockEl and domNode.
    const elementChain: HTMLElement[] = [];
    let cur: Node | null = domNode;

    while (cur && cur !== blockEl) {
      if (
        cur.nodeType === 1 &&
        (cur as HTMLElement).getAttribute('data-editor-node') === 'element'
      ) {
        elementChain.push(cur as HTMLElement);
      }
      cur = cur.parentNode;
    }

    const path: number[] = [blockIdx];
    let curEl: HTMLElement = unwrapContentRoot(blockEl);
    let curModel: Element = block;

    for (let i = elementChain.length - 1; i >= 0; i -= 1) {
      const targetEl = elementChain[i];
      const idx = indexOfElementChild(curEl, targetEl);

      if (idx < 0 || idx >= curModel.children.length) break;
      const nextModel = curModel.children[idx];

      if (!isEl(nextModel)) break;
      path.push(idx);
      curModel = nextModel;
      curEl = unwrapContentRoot(targetEl);
    }

    // Now curEl is the leaf-container element and curModel is the matching Element.
    if (domNode === curEl || domNode === blockEl) {
      const childCount = curModel.children.length;

      if (childCount === 0) return null;
      if (domOffset === 0) {
        const firstPath = findFirstLeafPath(curModel, path);

        return firstPath ? { offset: 0, path: firstPath } : null;
      }
      const targetChildIdx = Math.min(domOffset, childCount - 1);
      const targetChild = curModel.children[targetChildIdx];

      if (isTx(targetChild)) {
        const off = domOffset >= childCount ? targetChild.text.length : 0;

        return { offset: off, path: [...path, targetChildIdx] };
      }
      const nestedPath = findFirstLeafPath(targetChild, [
        ...path,
        targetChildIdx,
      ]);

      return nestedPath ? { offset: 0, path: nestedPath } : null;
    }

    // Find which direct child of curEl contains domNode.
    let directChild: Node | null = domNode;

    while (directChild && directChild.parentNode !== curEl) {
      directChild = directChild.parentNode;
    }
    if (!directChild) {
      const firstPath = findFirstLeafPath(curModel, path);

      return firstPath ? { offset: 0, path: firstPath } : null;
    }

    let leafIdx = 0;
    let prev = directChild.previousSibling;

    while (prev) {
      leafIdx += 1;
      prev = prev.previousSibling;
    }

    if (leafIdx >= curModel.children.length) {
      leafIdx = curModel.children.length - 1;
    }
    const leafModel = curModel.children[leafIdx];

    if (!leafModel) return null;
    if (!isTx(leafModel)) {
      const nestedPath = findFirstLeafPath(leafModel, [...path, leafIdx]);

      return nestedPath ? { offset: 0, path: nestedPath } : null;
    }

    if (isDOMText(domNode)) {
      const rawLen = leafModel.text.length;
      const effOffset =
        domNode.data === ZWS ? 0 : Math.max(0, Math.min(domOffset, rawLen));

      return { offset: effOffset, path: [...path, leafIdx] };
    }

    // Caret landed on a mark wrapper element (e.g. <strong>) at offset 0 or 1.
    const clampedOffset = domOffset > 0 ? leafModel.text.length : 0;

    return { offset: clampedOffset, path: [...path, leafIdx] };
  };

  let lastSyncedAnchorNode: Node | null = null;
  let lastSyncedAnchorOffset = -1;
  let lastSyncedFocusNode: Node | null = null;
  let lastSyncedFocusOffset = -1;
  let lastSyncedSelection: Selection = null;

  const getDocOrShadow = (): Document | ShadowRoot | null => {
    const root = editable.getRootNode?.();

    return root && (root.nodeType === 9 || root.nodeType === 11)
      ? (root as Document | ShadowRoot)
      : editable.ownerDocument;
  };

  const matchesLastSyncedDOMSelection = (): boolean => {
    if (
      !lastSyncedAnchorNode ||
      !lastSyncedAnchorNode.isConnected ||
      editor.read.selection.value() !== lastSyncedSelection
    ) {
      return false;
    }
    const docOrShadow = getDocOrShadow();
    const domSel = docOrShadow ? getSelection(docOrShadow) : null;

    return (
      domSel !== null &&
      domSel.anchorNode === lastSyncedAnchorNode &&
      domSel.anchorOffset === lastSyncedAnchorOffset &&
      domSel.focusNode === lastSyncedFocusNode &&
      domSel.focusOffset === lastSyncedFocusOffset
    );
  };

  const readDOMSelection = (): Selection => {
    const win = getDefaultView(editable);
    const root = editable.getRootNode?.();
    const docOrShadow =
      root && (root.nodeType === 9 || root.nodeType === 11)
        ? (root as Document | ShadowRoot)
        : (win?.document ?? editable.ownerDocument);
    const sel = docOrShadow ? getSelection(docOrShadow) : null;

    if (!sel || !sel.anchorNode || !sel.focusNode) return null;
    if (
      sel.isCollapsed ||
      (sel.anchorNode === sel.focusNode && sel.anchorOffset === sel.focusOffset)
    ) {
      if (!editable.contains(sel.anchorNode) && sel.anchorNode !== editable) {
        return null;
      }
      const anchor = toEditorPoint(sel.anchorNode, sel.anchorOffset);

      return anchor ? SelectionApi.text({ anchor, focus: anchor }) : null;
    }
    if (
      !editable.contains(sel.anchorNode) ||
      !editable.contains(sel.focusNode)
    ) {
      return null;
    }
    const anchor = toEditorPoint(sel.anchorNode, sel.anchorOffset);
    const focus = toEditorPoint(sel.focusNode, sel.focusOffset);

    if (!anchor || !focus) return null;

    return SelectionApi.text({ anchor, focus });
  };

  const syncDOMSelection = (selection: Selection, force = false): void => {
    const docOrShadow = getDocOrShadow();
    const domSel = docOrShadow ? getSelection(docOrShadow) : null;

    if (!domSel) return;

    if (!selection || !SelectionApi.isText(selection)) {
      lastSyncedAnchorNode = null;
      lastSyncedFocusNode = null;
      lastSyncedSelection = null;
      if (slotView.isVirtualized) {
        slotView.clearPins?.('selection');
      }
      if (domSel.anchorNode && editable.contains(domSel.anchorNode)) {
        onSyncGuard(true);
        try {
          if (docOrShadow) clearMountedDOMSelection(docOrShadow);
        } finally {
          onSyncGuard(false);
        }
      }

      return;
    }

    const isCollapsed =
      selection.anchor.offset === selection.focus.offset &&
      selection.anchor.path.length === selection.focus.path.length &&
      selection.anchor.path.every((v, i) => v === selection.focus.path[i]);

    if (slotView.isVirtualized) {
      slotView.clearPins?.('selection');
      const aIdx = selection.anchor.path[0];
      const fIdx = isCollapsed ? aIdx : selection.focus.path[0];

      if (typeof aIdx === 'number') slotView.pinBlock?.(aIdx, 'selection');
      if (typeof fIdx === 'number' && fIdx !== aIdx) {
        slotView.pinBlock?.(fIdx, 'selection');
      }
    }

    const aDom = toDOMPoint(selection.anchor);
    const fDom = isCollapsed ? aDom : toDOMPoint(selection.focus);

    if (!aDom || !fDom) {
      lastSyncedAnchorNode = null;
      lastSyncedFocusNode = null;
      lastSyncedSelection = null;

      return;
    }

    lastSyncedAnchorNode = aDom[0];
    lastSyncedAnchorOffset = aDom[1];
    lastSyncedFocusNode = fDom[0];
    lastSyncedFocusOffset = fDom[1];
    lastSyncedSelection = selection;

    if (
      !force &&
      domSel.anchorNode === aDom[0] &&
      domSel.anchorOffset === aDom[1] &&
      domSel.focusNode === fDom[0] &&
      domSel.focusOffset === fDom[1]
    ) {
      return;
    }

    onSyncGuard(true);
    try {
      writeMountedDOMSelection(domSel, aDom[0], aDom[1], fDom[0], fDom[1]);
    } catch {
      // Ignore transient detached-node Range errors during unmount.
    } finally {
      onSyncGuard(false);
    }
  };

  const findPathFromTarget = (target: EventTarget | null): Path | null => {
    if (!isDOMNode(target)) return null;
    if (target === editable) return [];
    const blockEl = getTopLevelBlockFromNode(editable, target);

    if (!blockEl) return null;
    const blockIdx = slotView.getBlockIndex(blockEl);

    if (target === blockEl) return [blockIdx];
    const pt = toEditorPoint(target, 0);

    if (pt) {
      // If caller passed a block element rather than text, return the element path.
      if (
        isDOMElement(target) &&
        target.getAttribute('data-editor-node') === 'element'
      ) {
        return pt.path.slice(0, -1);
      }

      return pt.path;
    }

    return [blockIdx];
  };

  const bridge: MountedDOMViewBridge = {
    findKey: (target: EventTarget | null): NodeKey | null => {
      const p = findPathFromTarget(target);

      if (!p || p.length === 0) return null;

      return editor.key(p);
    },
    findNode: (target: EventTarget | null): Descendant | null => {
      const p = findPathFromTarget(target);

      if (!p || p.length === 0) return null;

      return getModelAtPath(editor.read.value().children, p);
    },
    findPath: (target: EventTarget | null): readonly number[] | null =>
      findPathFromTarget(target),
    focus: (opts?: { preventScroll?: boolean }) => {
      onSyncGuard(true);
      try {
        editable.focus(opts);
      } finally {
        onSyncGuard(false);
      }
      const sel = editor.read.selection.value();

      if (sel) {
        syncDOMSelection(sel, true);
      }
    },
    getBlockElement: (index: number) => slotView.getBlockElement(index),
    toDOMNode,
    toDOMPoint,
    toEditorPoint,
  };

  const controller: MountedViewController = {
    editable,
    editor,
    getBlockElement: (index: number) => slotView.getBlockElement(index),
    matchesLastSyncedDOMSelection,
    readDOMSelection,
    resolveBlockIndex,
    slotView,
    syncDOMSelection,
    toDOMNode,
    toDOMPoint,
    toEditorPoint,
  };

  return { bridge, controller };
};

const indexOfElementChild = (
  parent: HTMLElement,
  child: HTMLElement
): number => {
  const kids = parent.children;

  for (let i = 0; i < kids.length; i += 1) {
    if (kids[i] === child) return i;
  }

  return -1;
};

const findFirstLeafPath = (node: Descendant, prefix: Path): Path | null => {
  if (isTx(node)) return prefix;
  if (!isEl(node) || node.children.length === 0) return null;

  return findFirstLeafPath(node.children[0], [...prefix, 0]);
};
