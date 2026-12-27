import {
  decorationFacet,
  type Descendant,
  facet,
  isElementNode,
  isTextNode,
  type NodeKey,
  type TextNode,
  childrenGet,
  chunksGet,
  nodeKey as plateNodeKey,
} from '../../core';
import {
  collectDirectChildElements,
  getContentContainer,
} from '../../dom/reconciler';
import { getSelectionForEditable } from '../../dom/selection-writes';
import type { EditorDomElement, MountInspection } from '../../dom/types';
import { isInternalControlTarget } from './helpers';
import type { BrowserHandleState } from './types';

const INLINE_DECO_SELECTOR =
  '[data-editor-leaf-slice="true"], [data-editor-decoration-replace="true"], [data-editor-decoration-widget="true"]';

const STANDARD_MARK_TAGS = new Set([
  'BR',
  'CODE',
  'EM',
  'MARK',
  'S',
  'STRONG',
  'SUB',
  'SUP',
  'U',
]);

function isSkipChromeElement(h: HTMLElement): boolean {
  return (
    h.getAttribute('data-editor-node') === 'element' ||
    h.hasAttribute('data-widget-key') ||
    h.hasAttribute('data-widget-portal') ||
    h.hasAttribute('data-editor-decoration-widget') ||
    h.hasAttribute('data-editor-decoration-replace') ||
    h.hasAttribute('data-foreign-surface') ||
    h.hasAttribute('data-editor-placeholder')
  );
}

function stampTextBearingSpans(rootEl: HTMLElement): boolean {
  let stamped = false;
  for (const child of Array.from(rootEl.children)) {
    const childEl = child as HTMLElement;
    if (
      childEl.tagName === 'BR' ||
      childEl.hasAttribute('data-editor-zero-width') ||
      childEl.hasAttribute('data-editor-node')
    ) {
      continue;
    }
    if (stampTextBearingSpans(childEl)) {
      stamped = true;
      continue;
    }
    const hasDirectText = Array.from(childEl.childNodes).some(
      (n) => n.nodeType === 3 && (n as globalThis.Text).data.length > 0
    );
    if (
      hasDirectText &&
      childEl.tagName === 'SPAN' &&
      childEl.getAttribute('data-editor-string') !== 'true'
    ) {
      childEl.setAttribute('data-editor-string', 'true');
      stamped = true;
    }
  }
  return stamped;
}

function ensureInnerStringSpan(
  doc: Document,
  textHost: HTMLElement,
  isEmpty = false,
  zwMode: 'n' | 'z' = 'n'
): boolean {
  let changed = false;
  const hostLength = textHost.getAttribute('data-editor-length');
  if (textHost.hasAttribute('data-editor-string')) {
    textHost.removeAttribute('data-editor-string');
    changed = true;
  }
  if (hostLength !== null) {
    textHost.removeAttribute('data-editor-length');
    changed = true;
  }
  if (isEmpty) {
    for (const strEl of Array.from(
      textHost.querySelectorAll<HTMLElement>('[data-editor-string="true"]')
    )) {
      if ((strEl.textContent ?? '').replaceAll('\uFEFF', '').length === 0) {
        strEl.removeAttribute('data-editor-string');
        strEl.setAttribute('data-editor-zero-width', zwMode);
        strEl.setAttribute('data-editor-length', '0');
        changed = true;
      }
    }
    if (
      textHost.querySelector(
        '[data-editor-zero-width], [data-live-markdown], [data-slot-token]'
      )
    ) {
      return changed;
    }
  } else {
    for (const zwEl of Array.from(
      textHost.querySelectorAll<HTMLElement>('[data-editor-zero-width]')
    )) {
      if ((zwEl.textContent ?? '').replaceAll('\uFEFF', '').length > 0) {
        zwEl.removeAttribute('data-editor-zero-width');
        zwEl.removeAttribute('data-editor-length');
        zwEl.setAttribute('data-editor-string', 'true');
        changed = true;
      }
    }
    const existing = textHost.querySelector<HTMLElement>(
      '[data-editor-string="true"], [data-editor-zero-width], [data-live-markdown], [data-slot-token]'
    );
    if (existing) {
      if (
        hostLength !== null &&
        existing.getAttribute('data-editor-string') === 'true' &&
        !existing.hasAttribute('data-editor-length')
      ) {
        existing.setAttribute('data-editor-length', hostLength);
        changed = true;
      }
      return changed;
    }
    if (stampTextBearingSpans(textHost)) {
      if (hostLength !== null) {
        const stamped = textHost.querySelector<HTMLElement>(
          '[data-editor-string="true"]'
        );
        if (stamped && !stamped.hasAttribute('data-editor-length')) {
          stamped.setAttribute('data-editor-length', hostLength);
        }
      }
      return true;
    }
  }
  let target: HTMLElement = textHost;
  while (target.childNodes.length === 1 && target.firstChild?.nodeType === 1) {
    const childEl = target.firstChild as HTMLElement;
    if (
      childEl.tagName === 'BR' ||
      childEl.hasAttribute('data-editor-string') ||
      childEl.hasAttribute('data-editor-zero-width')
    ) {
      break;
    }
    if (
      STANDARD_MARK_TAGS.has(childEl.tagName) ||
      childEl.hasAttribute('data-editor-leaf') ||
      childEl.hasAttribute('data-editor-authored-kind') ||
      childEl.hasAttribute('data-comment') ||
      childEl.hasAttribute('data-suggestion') ||
      (childEl.tagName === 'SPAN' &&
        !childEl.hasAttribute('data-editor-node') &&
        !childEl.hasAttribute('data-widget-key') &&
        !childEl.hasAttribute('data-live-markdown') &&
        !childEl.hasAttribute('data-slot-token'))
    ) {
      target = childEl;
      continue;
    }
    break;
  }
  const inner = doc.createElement('span');
  if (isEmpty) {
    inner.setAttribute('data-editor-zero-width', zwMode);
    inner.setAttribute('data-editor-length', '0');
  } else {
    inner.setAttribute('data-editor-string', 'true');
    if (hostLength !== null) {
      inner.setAttribute('data-editor-length', hostLength);
    }
  }
  while (target.firstChild) {
    inner.appendChild(target.firstChild);
  }
  target.appendChild(inner);
  return true;
}

export function createTextHostRepair(
  options: MountInspection,
  doc: Document,
  state: BrowserHandleState
): (restoreSelection: boolean) => void {
  const { domSpec, editable, editor, root, slotView, syncSelectionToDOM } =
    options;

  const ensureTextHostForBlock = (
    container: HTMLElement,
    modelNode: Descendant
  ): boolean => {
    if (!isElementNode(modelNode)) return false;
    if (container.hasAttribute('data-foreign-surface')) {
      return false;
    }
    const isVoidBlockNode =
      container.hasAttribute('data-editor-void') ||
      editor.state.schema.isVoid(modelNode.type);
    const contentRoot = getContentContainer(container);
    if (isVoidBlockNode) {
      const isInlineVoidNode = editor.state.schema.isInline(modelNode.type);
      let voidMutated = false;
      if (!isInlineVoidNode) {
        const blockKey = plateNodeKey(editor, modelNode, root);
        const blockKeyStr = blockKey !== null ? String(blockKey) : '';
        if (container.getAttribute('data-editor-node') !== 'element') {
          container.setAttribute('data-editor-node', 'element');
          voidMutated = true;
        }
        if (
          blockKeyStr &&
          container.getAttribute('data-editor-node-key') !== blockKeyStr
        ) {
          container.setAttribute('data-editor-node-key', blockKeyStr);
          voidMutated = true;
        }
      }
      if (
        contentRoot !== container &&
        modelNode.children.length === 1 &&
        isTextNode(modelNode.children[0])
      ) {
        const ro = !editable.isContentEditable;
        const portalEl = container.querySelector<HTMLElement>(
          ':scope > [data-widget-portal="true"]'
        );
        if (portalEl) {
          if (portalEl.getAttribute('contenteditable') !== 'false') {
            portalEl.setAttribute('contenteditable', 'false');
            voidMutated = true;
          }
          if (!isInlineVoidNode && portalEl.style.display === 'contents') {
            portalEl.style.display = '';
            voidMutated = true;
          }
          if (isInlineVoidNode) {
            if (container.getAttribute('contenteditable') !== 'false') {
              container.setAttribute('contenteditable', 'false');
              voidMutated = true;
            }
          } else if (
            !ro &&
            container.getAttribute('contenteditable') === 'false'
          ) {
            container.removeAttribute('contenteditable');
            voidMutated = true;
          }
        }
        if (isInlineVoidNode) {
          if (contentRoot.style.display !== 'inline') {
            contentRoot.style.display = 'inline';
            voidMutated = true;
          }
          if (contentRoot.style.width) {
            contentRoot.style.width = '';
            voidMutated = true;
          }
          if (contentRoot.style.height) {
            contentRoot.style.height = '';
            voidMutated = true;
          }
          if (contentRoot.style.overflow) {
            contentRoot.style.overflow = '';
            voidMutated = true;
          }
          if (contentRoot.style.lineHeight) {
            contentRoot.style.lineHeight = '';
            voidMutated = true;
          }
          if (contentRoot.style.fontSize) {
            contentRoot.style.fontSize = '';
            voidMutated = true;
          }
          if (contentRoot.style.verticalAlign) {
            contentRoot.style.verticalAlign = '';
            voidMutated = true;
          }
          if (contentRoot.style.color !== 'transparent') {
            contentRoot.style.color = 'transparent';
            voidMutated = true;
          }
          if (contentRoot.style.outline !== 'none') {
            contentRoot.style.outline = 'none';
            voidMutated = true;
          }
          if (contentRoot.style.pointerEvents !== 'none') {
            contentRoot.style.pointerEvents = 'none';
            voidMutated = true;
          }
          if (contentRoot.getAttribute('contenteditable') !== 'false') {
            contentRoot.setAttribute('contenteditable', 'false');
            voidMutated = true;
          }
          if (contentRoot.hasAttribute('data-editor-spacer')) {
            contentRoot.removeAttribute('data-editor-spacer');
            voidMutated = true;
          }
        } else {
          if (contentRoot.style.display !== 'block') {
            contentRoot.style.display = 'block';
            voidMutated = true;
          }
          if (contentRoot.style.height !== '0px') {
            contentRoot.style.height = '0px';
            contentRoot.style.overflow = 'hidden';
            contentRoot.style.lineHeight = '0';
            contentRoot.style.fontSize = '0';
            contentRoot.style.color = 'transparent';
            contentRoot.style.outline = 'none';
            contentRoot.style.pointerEvents = 'none';
            voidMutated = true;
          }
          if (ro) {
            if (contentRoot.getAttribute('contenteditable') !== 'false') {
              contentRoot.setAttribute('contenteditable', 'false');
              voidMutated = true;
            }
          } else if (contentRoot.hasAttribute('contenteditable')) {
            contentRoot.removeAttribute('contenteditable');
            voidMutated = true;
          }
        }
        if (contentRoot.hasAttribute('aria-hidden')) {
          contentRoot.removeAttribute('aria-hidden');
          voidMutated = true;
        }
        const key = plateNodeKey(editor, modelNode.children[0], root);
        const keyStr = key !== null ? String(key) : '';
        let voidTextHost = contentRoot.querySelector<HTMLElement>(
          ':scope > [data-editor-node="text"]'
        );
        if (!voidTextHost) {
          voidTextHost = doc.createElement('span');
          voidTextHost.setAttribute('data-editor-node', 'text');
          if (keyStr) voidTextHost.setAttribute('data-editor-node-key', keyStr);
          const zw = doc.createElement('span');
          zw.setAttribute('data-editor-zero-width', 'z');
          zw.setAttribute('data-editor-length', '0');
          zw.style.caretColor = 'transparent';
          zw.style.userSelect = 'text';
          zw.style.setProperty('-webkit-user-select', 'text');
          zw.textContent = '\uFEFF';
          voidTextHost.appendChild(zw);
          contentRoot.appendChild(voidTextHost);
          voidMutated = true;
        } else {
          if (
            keyStr &&
            voidTextHost.getAttribute('data-editor-node-key') !== keyStr
          ) {
            voidTextHost.setAttribute('data-editor-node-key', keyStr);
            voidMutated = true;
          }
          const existingZw = voidTextHost.querySelector<HTMLElement>(
            '[data-editor-zero-width]'
          );
          if (existingZw && existingZw.style.userSelect !== 'text') {
            existingZw.style.caretColor = 'transparent';
            existingZw.style.userSelect = 'text';
            existingZw.style.setProperty('-webkit-user-select', 'text');
            voidMutated = true;
          } else if (!existingZw) {
            const zw = doc.createElement('span');
            zw.setAttribute('data-editor-zero-width', 'z');
            zw.setAttribute('data-editor-length', '0');
            zw.style.caretColor = 'transparent';
            zw.style.userSelect = 'text';
            zw.style.setProperty('-webkit-user-select', 'text');
            zw.textContent = '\uFEFF';
            const leafHost =
              voidTextHost.querySelector<HTMLElement>(
                '[data-editor-leaf="true"]'
              ) ?? voidTextHost;
            leafHost.textContent = '';
            leafHost.appendChild(zw);
            voidMutated = true;
          }
        }
        return voidMutated;
      }
      return voidMutated;
    }
    let mutated = false;
    if (
      container.hasAttribute('data-widget-key') &&
      contentRoot === container
    ) {
      return false;
    }
    if (modelNode.children.length === 1 && isTextNode(modelNode.children[0])) {
      const leaf = modelNode.children[0];
      const key = plateNodeKey(editor, leaf, root);
      const keyStr = key !== null ? String(key) : '';
      let textHost = contentRoot.querySelector<HTMLElement>(
        ':scope > [data-editor-node="text"]'
      );
      if (!textHost) {
        textHost = doc.createElement('span');
        textHost.setAttribute('data-editor-node', 'text');
        textHost.setAttribute('data-editor-text-flow', 'true');
        textHost.setAttribute('data-editor-text-flow-host', 'true');
        if (keyStr) textHost.setAttribute('data-editor-node-key', keyStr);
        while (contentRoot.firstChild) {
          textHost.appendChild(contentRoot.firstChild);
        }
        contentRoot.appendChild(textHost);
        mutated = true;
      } else {
        if (
          keyStr &&
          textHost.getAttribute('data-editor-node-key') !== keyStr
        ) {
          textHost.setAttribute('data-editor-node-key', keyStr);
          mutated = true;
        }
        if (textHost.getAttribute('data-editor-text-flow') !== 'true') {
          textHost.setAttribute('data-editor-text-flow', 'true');
          mutated = true;
        }
        if (textHost.getAttribute('data-editor-text-flow-host') !== 'true') {
          textHost.setAttribute('data-editor-text-flow-host', 'true');
          mutated = true;
        }
      }
      if (textHost.hasAttribute('data-editor-void')) {
        textHost.removeAttribute('data-editor-void');
        mutated = true;
      }
      if (textHost.querySelector(INLINE_DECO_SELECTOR)) {
        (container as EditorDomElement).__edTextNode = undefined;
        return mutated;
      }
      const hasMarks = Object.keys(leaf).some(
        (k) => k !== 'text' && leaf[k] !== undefined && leaf[k] !== false
      );
      const hasRuntimeDecorators =
        facet(editor, decorationFacet).length > 0 ||
        Boolean(domSpec?.decorateTextLeaf);
      const hasNonTextChildren =
        !hasMarks &&
        Array.from(textHost.childNodes).some((n) => {
          if (n.nodeType !== 1) return false;
          const h = n as HTMLElement;
          if (
            hasRuntimeDecorators &&
            h.tagName === 'SPAN' &&
            Array.from(h.attributes).some((attr) =>
              attr.name.startsWith('data-')
            )
          ) {
            return false;
          }
          return (
            !STANDARD_MARK_TAGS.has(h.tagName) &&
            !h.hasAttribute('data-editor-leaf') &&
            !h.hasAttribute('data-editor-string') &&
            !h.hasAttribute('data-editor-zero-width') &&
            !h.hasAttribute('data-editor-decoration') &&
            !h.hasAttribute('data-editor-authored-kind') &&
            !h.hasAttribute('data-comment') &&
            !h.hasAttribute('data-suggestion') &&
            !h.hasAttribute('data-editor-node') &&
            !h.hasAttribute('data-slot-token')
          );
        });
      const expectedText = leaf.text;
      const expectedDomText = expectedText.endsWith('\n')
        ? `${expectedText}\n`
        : expectedText;
      const curText = (textHost.textContent ?? '').replaceAll('\uFEFF', '');
      const matchesExpectedText = curText === expectedDomText;
      const isInlineNode = editor.state.schema.isInline(modelNode.type);
      const hasInlineEmptyBr =
        isInlineNode &&
        expectedText.length === 0 &&
        Boolean(textHost.querySelector('br'));
      if (
        hasNonTextChildren ||
        hasInlineEmptyBr ||
        (!hasMarks && !matchesExpectedText)
      ) {
        textHost.textContent = '';
        const inner = doc.createElement('span');
        if (expectedText.length > 0) {
          inner.setAttribute('data-editor-string', 'true');
          inner.textContent = expectedDomText;
          if (expectedText.endsWith('\n')) {
            inner.setAttribute(
              'data-editor-length',
              String(expectedText.length)
            );
          }
        } else if (isInlineNode) {
          inner.setAttribute('data-editor-zero-width', 'z');
          inner.setAttribute('data-editor-length', '0');
          inner.textContent = '\uFEFF';
        } else {
          inner.setAttribute('data-editor-zero-width', 'n');
          inner.setAttribute('data-editor-length', '0');
          inner.appendChild(doc.createElement('br'));
        }
        textHost.appendChild(inner);
        mutated = true;
      } else if (
        ensureInnerStringSpan(
          doc,
          textHost,
          expectedText.length === 0,
          isInlineNode ? 'z' : 'n'
        )
      ) {
        mutated = true;
      }
      if (
        !hasMarks &&
        expectedText.endsWith('\n') &&
        !textHost.querySelector('[data-editor-decoration="true"]')
      ) {
        const strSpans = textHost.querySelectorAll<HTMLElement>(
          '[data-editor-string="true"]'
        );
        const strSpan = strSpans.length === 1 ? strSpans[0] : null;
        const lenStr = String(expectedText.length);
        if (strSpan && strSpan.getAttribute('data-editor-length') !== lenStr) {
          strSpan.setAttribute('data-editor-length', lenStr);
          mutated = true;
        }
      }
      const edContainer = container as EditorDomElement;
      const stringSpan = textHost.querySelector<HTMLElement>(
        '[data-editor-string="true"]'
      );
      const candidateText =
        stringSpan?.firstChild && stringSpan.firstChild.nodeType === 3
          ? (stringSpan.firstChild as globalThis.Text)
          : textHost.firstChild && textHost.firstChild.nodeType === 3
            ? (textHost.firstChild as globalThis.Text)
            : undefined;
      edContainer.__edTextNode =
        candidateText && candidateText.data === expectedDomText
          ? candidateText
          : undefined;
      return mutated;
    }

    const directElements = collectDirectChildElements(contentRoot, container);
    let elOrdinal = 0;
    for (const child of modelNode.children) {
      if (isElementNode(child)) {
        const el = directElements[elOrdinal];
        elOrdinal += 1;
        if (el && ensureTextHostForBlock(el, child)) {
          mutated = true;
        }
      }
    }
    if (modelNode.children.some(isTextNode)) {
      const modelHasElems = modelNode.children.some(isElementNode);
      if (modelHasElems && directElements.length > 0) {
        const modelSegs: TextNode[][] = [[]];
        for (const ch of modelNode.children) {
          if (isElementNode(ch)) modelSegs.push([]);
          else modelSegs.at(-1)?.push(ch);
        }
        if (modelSegs.length === directElements.length + 1) {
          for (let segIdx = 0; segIdx < modelSegs.length; segIdx += 1) {
            const segLeaves = modelSegs[segIdx];
            if (!segLeaves.some((l) => l.text.length === 0)) continue;
            const prevEl = segIdx > 0 ? directElements[segIdx - 1] : null;
            const nextEl =
              segIdx < directElements.length ? directElements[segIdx] : null;
            const segDomNodes: Node[] = [];
            for (
              let cur: Node | null = prevEl
                ? prevEl.nextSibling
                : contentRoot.firstChild;
              cur && cur !== nextEl;
              cur = cur.nextSibling
            ) {
              if (cur.nodeType === 3) segDomNodes.push(cur);
              else if (
                cur.nodeType === 1 &&
                !isSkipChromeElement(cur as HTMLElement)
              ) {
                segDomNodes.push(cur);
              }
            }
            if (segDomNodes.length < segLeaves.length) {
              let domCursor = 0;
              for (const leaf of segLeaves) {
                if (leaf.text.length === 0) {
                  const curDom = segDomNodes[domCursor] ?? null;
                  const isExistingZw =
                    curDom?.nodeType === 1 &&
                    Boolean(
                      (curDom as HTMLElement).querySelector(
                        '[data-editor-zero-width]'
                      )
                    );
                  if (isExistingZw) {
                    domCursor += 1;
                  } else {
                    const wrap = doc.createElement('span');
                    wrap.setAttribute('data-editor-node', 'text');
                    const key = plateNodeKey(editor, leaf, root);
                    if (key !== null) {
                      wrap.setAttribute('data-editor-node-key', String(key));
                    }
                    const zw = doc.createElement('span');
                    zw.setAttribute('data-editor-zero-width', 'z');
                    zw.setAttribute('data-editor-length', '0');
                    zw.textContent = '\uFEFF';
                    wrap.appendChild(zw);
                    const ref = curDom ?? nextEl;
                    if (ref && ref.parentNode) {
                      ref.parentNode.insertBefore(wrap, ref);
                    } else contentRoot.appendChild(wrap);
                    mutated = true;
                  }
                } else {
                  domCursor += 1;
                }
              }
            }
          }
        }
      }

      let textLeafIdx = 0;
      const textLeaves = modelNode.children.filter(isTextNode);
      for (const domChild of Array.from(contentRoot.childNodes)) {
        if (domChild.nodeType === 3) {
          const leaf = textLeaves[textLeafIdx];
          if (
            (domChild as globalThis.Text).data.length === 0 &&
            leaf &&
            leaf.text.length > 0
          ) {
            continue;
          }
          textLeafIdx += 1;
          const wrap = doc.createElement('span');
          wrap.setAttribute('data-editor-node', 'text');
          if (leaf) {
            const key = plateNodeKey(editor, leaf, root);
            if (key !== null) {
              wrap.setAttribute('data-editor-node-key', String(key));
            }
          }
          const inner = doc.createElement('span');
          const rawData = (domChild as globalThis.Text).data;
          const isEmptyText = rawData.length === 0 || leaf?.text.length === 0;
          if (isEmptyText) {
            inner.setAttribute('data-editor-zero-width', 'z');
            inner.setAttribute('data-editor-length', '0');
            domChild.before(wrap);
            if (!rawData.includes('\uFEFF')) {
              (domChild as globalThis.Text).data = '\uFEFF';
            }
          } else {
            inner.setAttribute('data-editor-string', 'true');
            domChild.before(wrap);
          }
          inner.appendChild(domChild);
          wrap.appendChild(inner);
          mutated = true;
        } else if (domChild.nodeType === 1) {
          const h = domChild as HTMLElement;
          if (isSkipChromeElement(h)) {
            continue;
          }
          const leaf = textLeaves[textLeafIdx];
          textLeafIdx += 1;
          if (h.getAttribute('data-editor-node') !== 'text') {
            h.setAttribute('data-editor-node', 'text');
            mutated = true;
          }
          const leafIsEmpty = leaf
            ? leaf.text.length === 0
            : (h.textContent ?? '').replaceAll('\uFEFF', '').length === 0;
          if (
            !h.querySelector(INLINE_DECO_SELECTOR) &&
            ensureInnerStringSpan(doc, h, leafIsEmpty, 'z')
          ) {
            mutated = true;
          }
          if (leaf) {
            const key = plateNodeKey(editor, leaf, root);
            if (
              key !== null &&
              h.getAttribute('data-editor-node-key') !== String(key)
            ) {
              h.setAttribute('data-editor-node-key', String(key));
              mutated = true;
            }
          }
        }
      }
    }
    return mutated;
  };

  return (restoreSelection: boolean): void => {
    if (
      state.destroyed ||
      state.repairing ||
      state.isComposing ||
      !editable.isConnected
    ) {
      return;
    }
    state.repairing = true;
    try {
      let repaired = false;
      const children = childrenGet(editor, root);
      if (
        !slotView.isVirtualized &&
        editable.children.length < children.length
      ) {
        const chunks = chunksGet(editor, root);
        slotView.mountAll(
          children,
          (node) =>
            plateNodeKey(editor, node, root) ?? (0 as unknown as NodeKey),
          chunks
        );
        repaired = true;
      }
      const validBlocks = new Set<HTMLElement>();
      for (let i = 0; i < children.length; i += 1) {
        const blockEl = slotView.getBlockElement(i);
        if (blockEl) validBlocks.add(blockEl);
      }
      for (const child of Array.from(editable.children)) {
        const htmlChild = child as HTMLElement;
        if (
          !validBlocks.has(htmlChild) &&
          !htmlChild.hasAttribute('data-editor-node') &&
          !htmlChild.hasAttribute('data-widget-key') &&
          !htmlChild.hasAttribute('data-editor-spacer') &&
          !htmlChild.hasAttribute('data-virtual-spacer') &&
          !htmlChild.hasAttribute('data-editor-view-selection') &&
          !htmlChild.hasAttribute('data-editor-drop-cursor') &&
          !htmlChild.hasAttribute('data-editor-root-chrome-ignore')
        ) {
          htmlChild.remove();
          repaired = true;
        }
      }
      for (let i = 0; i < children.length; i += 1) {
        const blockEl = slotView.getBlockElement(i);
        if (
          blockEl &&
          !blockEl.hasAttribute('data-editor-folded') &&
          ensureTextHostForBlock(blockEl, children[i])
        ) {
          repaired = true;
        }
      }
      if (restoreSelection) {
        if (repaired) {
          syncSelectionToDOM();
        } else if (!editable.isContentEditable) {
          const domSel = getSelectionForEditable(editable);
          if (
            domSel?.anchorNode?.isConnected &&
            editable.contains(domSel.anchorNode) &&
            !isInternalControlTarget(editable, domSel.anchorNode)
          ) {
            syncSelectionToDOM();
          }
        }
      }
    } finally {
      state.repairing = false;
    }
  };
}
