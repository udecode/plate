import * as C from '../../core';
import type { ChildPatch } from '../create-dom';
import { createLeafDomNode } from '../create-leaf';
import * as DT from '../dom-tree';
import { getActiveElement } from '../platform';
import type { DOMSyncTrack, EditorDomElement } from '../types';
import * as Q from './dom-queries';
import { createDOMSlot } from './dom-slot';
import { patchAttrs } from './tiles';

export function wrapTrailingSoftBreak(tn: Text, text: string) {
  const p = tn.parentElement;
  if (!p) return;
  const len = String(text.length);
  if (DT.getAttr(p, 'data-editor-string') === 'true') {
    DT.syncAttr(p, 'data-editor-length', len);
    return;
  }
  const d = tn.ownerDocument;
  const ts = d.createElement('span');
  const ss = d.createElement('span');
  ts.setAttribute(DT.ATTR_NODE, 'text');
  ss.setAttribute('data-editor-string', 'true');
  ss.setAttribute('data-editor-length', len);
  tn.before(ts);
  ts.appendChild(ss).appendChild(tn);
}

export function computeTextDiff(prev: string, next: string) {
  let prefix = 0;
  const minLen = Math.min(prev.length, next.length);
  while (
    prefix < minLen &&
    prev.charCodeAt(prefix) === next.charCodeAt(prefix)
  ) {
    prefix += 1;
  }
  let suffix = 0;
  const maxSuffix = minLen - prefix;
  while (
    suffix < maxSuffix &&
    prev.charCodeAt(prev.length - 1 - suffix) ===
      next.charCodeAt(next.length - 1 - suffix)
  ) {
    suffix += 1;
  }
  return {
    insert: next.slice(prefix, next.length - suffix),
    prefix,
    remLen: prev.length - prefix - suffix,
  };
}

export function patchTextNodeMinimal(
  tn: globalThis.Text,
  nextText: string,
  track?: DOMSyncTrack
): void {
  const cur = tn.data;
  if (cur === nextText) return;
  const { insert, prefix, remLen } = computeTextDiff(cur, nextText);
  tn.replaceData(prefix, remLen, insert);
  if (tn.data !== nextText) tn.data = nextText;
  if (track?.node === tn) track.written = true;
}

export const createEmptyTextSpan = (
  doc: Document,
  leaf: C.TextNode,
  resolveKey?: (node: C.Descendant) => C.NodeKey
) =>
  createLeafDomNode(
    doc,
    leaf,
    [],
    undefined,
    false,
    undefined,
    false,
    true,
    resolveKey
  );

export function ensureMixedEmptyTextSpacers(
  el: HTMLElement,
  model: C.Descendant,
  key?: (node: C.Descendant) => C.NodeKey,
  isFrameworkNode?: (node: Node) => boolean
): void {
  if (
    !C.isElementNode(model) ||
    DT.hasAttr(el, 'data-editor-void') ||
    DT.hasAttr(el, DT.ATTR_FOREIGN) ||
    !model.children.some(C.isElementNode)
  ) {
    return;
  }
  const container = Q.getContentContainer(el);
  const elements = Q.collectDirectChildElements(container, el);
  let at = 0;
  let child = container.firstChild;
  for (const node of model.children) {
    if (C.isElementNode(node)) {
      const element = elements[at];
      at += 1;
      if (!element) return;
      ensureMixedEmptyTextSpacers(element, node, key, isFrameworkNode);
      child = element.nextSibling;
    } else {
      const end = elements[at] ?? null;
      while (
        child &&
        child !== end &&
        Q.isNonLeafChromeNode(child, isFrameworkNode)
      ) {
        child = child.nextSibling;
      }
      if (
        !node.text &&
        (child === end ||
          child?.nodeType !== 1 ||
          !(child as Element).querySelector('[data-editor-zero-width]'))
      ) {
        const span = createEmptyTextSpan(el.ownerDocument, node, key);
        if (child) child.before(span);
        else container.append(span);
      } else if (child && child !== end) child = child.nextSibling;
    }
  }
}

function patchWrappedText(host: HTMLElement, next: Text, track?: DOMSyncTrack) {
  const text = Q.getWrappedPlainTextNode(host);
  if (!text?.parentElement) return false;
  patchTextNodeMinimal(text, next.data, track);
  DT.syncAttr(
    text.parentElement,
    'data-editor-length',
    next.parentElement
      ? DT.getAttr(next.parentElement, 'data-editor-length')
      : null
  );
  return true;
}

export const markTrack = (track: DOMSyncTrack | undefined, node?: Node) => {
  if (!track) return;
  track.structural = true;
  if (node && track.node && node.contains(track.node)) track.written = true;
};

export function createChildPatcher(
  parent: HTMLElement,
  track?: DOMSyncTrack,
  markHosts?: Set<HTMLElement>,
  first: ChildNode | null = parent.firstChild,
  end: ChildNode | null = null,
  skip?: (node: ChildNode) => boolean,
  onDetach?: (child: ChildNode) => void,
  keep?: (child: ChildNode) => boolean,
  resolveKey?: (node: C.Descendant) => C.NodeKey
): ChildPatch {
  let child = first;
  let keyed: Map<C.NodeKey, EditorDomElement> | undefined;
  const slot = createDOMSlot(parent, end);
  const advance = () => {
    if (skip) {
      while (child && child !== end && skip(child)) child = child.nextSibling;
    }
  };
  return {
    finish() {
      advance();
      while (child && child !== end) {
        const next = child.nextSibling;
        if (!keep?.(child)) {
          onDetach?.(child);
          markTrack(track, child);
          Q.safeRemoveNode(child);
        }
        child = next;
        advance();
      }
    },
    place(part, stationary) {
      advance();
      if (
        child === part ||
        (child && child.parentNode !== parent && part.parentNode === parent)
      ) {
        child = part.nextSibling;
        return;
      }
      if (child && child !== end) {
        if (
          child.nodeType === 1 &&
          DT.isTextDOM(part) &&
          patchWrappedText(child as HTMLElement, part, track)
        ) {
          child = child.nextSibling;
          return;
        }
        if (
          child.nodeName === part.nodeName &&
          (child.nodeType === 3 ||
            (!DT.isEditorElementHost(child as Element) &&
              !DT.isEditorElementHost(part as Element) &&
              !(child as EditorDomElement).__edDr &&
              !(part as EditorDomElement).__edDr))
        ) {
          const sibling = child.nextSibling;
          patchLeaf(child, part, track, markHosts);
          child = sibling;
          return;
        }
      }
      markTrack(track, part);
      const doc = parent.ownerDocument;
      const active = getActiveElement(doc);
      const focusedInside = Boolean(
        active && active !== parent && part.contains(active)
      );
      if (
        (focusedInside || stationary) &&
        part.parentNode === parent &&
        child?.parentNode === parent
      ) {
        let cur: ChildNode | null = child;
        while (cur && cur !== end && cur !== part) cur = cur.nextSibling;
        if (cur === part) {
          const ref = part.nextSibling;
          for (let n: ChildNode | null = child; n && n !== part;) {
            const next: ChildNode | null = n.nextSibling;
            if (!skip?.(n)) slot.insertChild(n, ref);
            n = next;
          }
          child = ref;
          return;
        }
      }
      slot.insertChild(part, child);
      if (
        focusedInside &&
        active?.isConnected &&
        getActiveElement(doc) !== active
      ) {
        (active as HTMLElement).focus?.({ preventScroll: true });
      }
    },
    take(key) {
      advance();
      if (
        child &&
        child !== end &&
        Q.keyOf(child as EditorDomElement, resolveKey) === key
      ) {
        return child as EditorDomElement;
      }
      if (!keyed) {
        keyed = new Map();
        for (let n = child; n && n !== end; n = n.nextSibling) {
          const k = Q.keyOf(n as EditorDomElement, resolveKey);
          if (k !== undefined) keyed.set(k, n as EditorDomElement);
        }
      }
      return keyed.get(key);
    },
  };
}

function patchLeaf(
  current: ChildNode,
  next: Node,
  track?: DOMSyncTrack,
  markHosts?: Set<HTMLElement>
): void {
  if (DT.isTextDOM(current)) {
    patchTextNodeMinimal(current, next.nodeValue ?? '', track);
    return;
  }
  const host = current as HTMLElement;
  const fresh = next as HTMLElement;
  if (DT.hasAttr(host, Q.SYNC_REASON)) {
    const leaf = host.querySelector('[data-editor-leaf]');
    const updated = fresh.firstElementChild;
    if (
      leaf &&
      updated &&
      DT.hasAttr(updated, 'data-editor-leaf') &&
      DT.hasAttr(fresh, Q.SYNC_REASON)
    ) {
      patchAttrs(host, fresh);
      patchLeaf(leaf, updated, track, markHosts);
    } else {
      host.before(fresh);
      host.remove();
      if (track) track.structural = true;
    }
    return;
  }
  if (
    host.firstElementChild &&
    DT.isTextHost(host) &&
    DT.getAttr(fresh, 'data-editor-string') === 'true'
  ) {
    const flat = DT.getSingleTextChild(fresh);
    if (flat && patchWrappedText(host, flat, track)) {
      fresh.removeAttribute('data-editor-string');
      fresh.removeAttribute('data-editor-length');
      patchAttrs(host, fresh);
      return;
    }
  }
  patchAttrs(host, fresh);
  if (markHosts && DT.hasAttr(host, Q.SYNC_REASON)) markHosts.add(host);
  const children = createChildPatcher(host, track, markHosts);
  for (const part of [...next.childNodes]) {
    const p = part as EditorDomElement;
    const hit =
      p.__edDr && p.__edKey !== undefined
        ? children.take(p.__edKey)
        : undefined;
    if (hit) {
      patchAttrs(hit, p);
      hit.__edDr = p.__edDr;
      hit.__edDrVer = p.__edDrVer;
    }
    children.place(hit ?? part);
  }
  children.finish();
}
