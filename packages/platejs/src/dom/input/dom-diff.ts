import * as C from '../../core';
import { elOf, getAttr, hasAttr, isTextDOM } from '../dom-tree';
import { isOwnedBlockVoidContentNode } from '../editing-host';
import * as IH from '../input-helpers';
import { getContentContainer } from '../render/dom-queries';
import { computeTextDiff } from '../render/leaf-patcher';
import type * as T from '../types';
import { fromDOMPoint, getDeco, stripZW } from './points';

export interface TextDelta {
  readonly deleted: number;
  readonly inserted: string;
  readonly start: number;
}

/**
 * Minimal prefix/suffix diff turning a DOM text mutation into a single splice.
 * When repeated characters create equivalent edit positions (e.g. 'aaa' -> 'aaaa'),
 * disambiguates using the post-edit DOM caret offset so the splice lands at the real caret.
 */
export function computeTextDelta(
  before: string,
  after: string,
  caretAfterOffset?: number
): TextDelta | null {
  if (before === after) return null;
  if (caretAfterOffset !== undefined) {
    const minLen = Math.min(before.length, after.length);
    let maxP = 0;
    while (
      maxP < minLen &&
      before.charCodeAt(maxP) === after.charCodeAt(maxP)
    ) {
      maxP += 1;
    }
    let maxS = 0;
    while (
      maxS < minLen &&
      before.charCodeAt(before.length - 1 - maxS) ===
        after.charCodeAt(after.length - 1 - maxS)
    ) {
      maxS += 1;
    }
    const overlap = maxP + maxS - minLen;
    if (overlap > 0) {
      const minStart = maxP - overlap;
      const lenDelta = after.length - before.length;
      const preferred =
        lenDelta > 0 ? caretAfterOffset - lenDelta : caretAfterOffset;
      const start = Math.max(minStart, Math.min(maxP, preferred));
      const deleted = lenDelta < 0 ? -lenDelta : 0;
      const inserted = lenDelta > 0 ? after.slice(start, start + lenDelta) : '';
      return { deleted, inserted, start };
    }
  }
  const { insert, prefix, remLen } = computeTextDiff(before, after);
  return { deleted: remLen, inserted: insert, start: prefix };
}

/**
 * Reads the logical model text of a live DOM Text node, stripping zero-width sentinels
 * and the synthetic trailing '\n' emitted for trailing soft-break leaves (`data-editor-length`).
 */
export function readLogicalLeafText(
  textNode: Text,
  expectedText: string
): { readonly hasTrailingSentinel: boolean; readonly text: string } {
  const raw = stripZW(textNode.data);
  const parent = textNode.parentElement;
  const lenAttr = parent ? getAttr(parent, 'data-editor-length') : null;
  if (lenAttr === '0') {
    return {
      hasTrailingSentinel: raw.endsWith('\n'),
      text: raw.endsWith('\n') ? raw.slice(0, -1) : raw,
    };
  }
  if (lenAttr !== null && expectedText.endsWith('\n') && raw.endsWith('\n')) {
    return { hasTrailingSentinel: true, text: raw.slice(0, -1) };
  }
  return { hasTrailingSentinel: false, text: raw };
}

/**
 * Resolves [start, end] model offsets for a Text node inside a leaf host that may
 * contain multiple text slices (e.g. inline mark decoration spans without slice attrs).
 */
export function resolveLeafTextSliceBounds(
  textNode: Text,
  leafLength: number,
  startOffset: number,
  editable: HTMLElement,
  foreignSurfaces: T.ForeignSurfaceRegistry
): readonly [number, number] {
  const leafHost =
    textNode.parentElement?.closest<HTMLElement>('[data-editor-node="text"]') ??
    textNode.parentElement?.closest<HTMLElement>('[data-editor-string]');
  let beforeLen = 0;
  let afterLen = 0;
  let count = 0;
  if (!leafHost || !editable.contains(leafHost)) {
    count = 1;
    for (
      let n = textNode.previousSibling;
      n?.nodeType === 3;
      n = n.previousSibling
    ) {
      beforeLen += stripZW((n as Text).data).length;
      count += 1;
    }
    for (let n = textNode.nextSibling; n?.nodeType === 3; n = n.nextSibling) {
      afterLen += stripZW((n as Text).data).length;
      count += 1;
    }
  } else {
    let seenSelf = false;
    const walk = (n: Node) => {
      if (n === textNode) {
        seenSelf = true;
        count += 1;
      } else if (n.nodeType === 3) {
        const len = stripZW((n as Text).data).length;
        if (seenSelf) afterLen += len;
        else beforeLen += len;
        count += 1;
      } else if (
        n.nodeType === 1 &&
        !isSkippedFallbackEl(n as Element, editable, foreignSurfaces)
      ) {
        for (const ch of n.childNodes) walk(ch);
      }
    };
    walk(leafHost);
  }
  if (count <= 1) return [0, leafLength];
  const s = Math.max(0, Math.min(leafLength, startOffset || beforeLen));
  return [s, Math.max(s, leafLength - afterLen)];
}

const IGNORED_SEL =
  '[data-editor-root-chrome-ignore],[data-editor-decoration-widget],[data-editor-decoration-replace],[data-editor-decoration-block],[data-editor-placeholder],[data-editor-placeholder-anchor],[data-editor-node-selection-ime],[data-editor-page-gap-row],[data-editor-table-header-mirror]';
const REMOVED_SKIP_SEL =
  '[data-editor-root-chrome-ignore],[data-editor-decoration-widget],[data-editor-placeholder-anchor],[data-editor-page-gap-row],[data-editor-table-header-mirror]';

const isIgnoredMutationTarget = (
  editable: HTMLElement,
  foreignSurfaces: T.ForeignSurfaceRegistry,
  node: Node | null
): boolean => {
  if (
    !node ||
    !editable.contains(node) ||
    IH.isInsideNestedEditorRoot(editable, node)
  ) {
    return true;
  }
  if (
    foreignSurfaces.contains(node) &&
    !isOwnedBlockVoidContentNode(editable, node, foreignSurfaces)
  ) {
    return true;
  }
  const el = elOf(node);
  if (!el || el === editable) return false;
  if (el.closest(IGNORED_SEL)) return true;
  const nearest = el.closest<HTMLElement>(
    '[data-widget-portal],[data-widget-content],[data-editor-content-slice]'
  );
  if (
    !nearest ||
    !editable.contains(nearest) ||
    !hasAttr(nearest, 'data-widget-portal') ||
    hasAttr(nearest, 'data-widget-content')
  ) {
    return false;
  }
  for (
    let c: HTMLElement | null = el;
    c && c !== nearest;
    c = c.parentElement
  ) {
    for (const ch of c.children) {
      if (hasAttr(ch, 'data-editor-content-slice')) return false;
    }
  }
  return true;
};

/** Classifies a batch of MutationRecords into dirty text nodes, dirty block indices, and structural breaks. */
export function collectDirtyDOMMutations(
  editable: HTMLElement,
  foreignSurfaces: T.ForeignSurfaceRegistry,
  records: readonly MutationRecord[],
  focusNode?: Node | null,
  fallbackBlockIndex?: number
): {
  readonly dirtyBlocks: Set<number>;
  readonly dirtyText: Set<Text>;
  readonly editableChildList: boolean;
  readonly structural: boolean;
} {
  const dirtyText = new Set<Text>();
  const dirtyBlocks = new Set<number>();
  let structural = false;
  let editableChildList = false;

  const markNode = (node: Node | null, isStruct: boolean) => {
    if (isIgnoredMutationTarget(editable, foreignSurfaces, node)) return;
    if (isTextDOM(node)) dirtyText.add(node);
    const blkEl = IH.findEnclosingBlockEl(editable, node);
    if (blkEl && typeof blkEl.__edBlockIdx === 'number') {
      dirtyBlocks.add(blkEl.__edBlockIdx);
    } else if (node === editable && isStruct) {
      editableChildList = true;
      structural = true;
    }
    if (isStruct) structural = true;
  };

  for (const rec of records) {
    if (rec.type === 'characterData') {
      markNode(rec.target, false);
    } else if (
      rec.type === 'childList' &&
      !isIgnoredMutationTarget(editable, foreignSurfaces, rec.target)
    ) {
      let relevant = false;
      for (const n of rec.addedNodes) {
        if (!isIgnoredMutationTarget(editable, foreignSurfaces, n)) {
          relevant = true;
          if (isTextDOM(n)) dirtyText.add(n);
        }
      }
      for (const n of rec.removedNodes) {
        const el = elOf(n);
        if (!el || !el.matches(REMOVED_SKIP_SEL)) {
          relevant = true;
          break;
        }
      }
      if (relevant) markNode(rec.target, true);
    }
  }

  if (focusNode && isTextDOM(focusNode)) markNode(focusNode, false);
  if (
    typeof fallbackBlockIndex === 'number' &&
    fallbackBlockIndex >= 0 &&
    !dirtyBlocks.size &&
    !dirtyText.size
  ) {
    dirtyBlocks.add(fallbackBlockIndex);
  }
  return { dirtyBlocks, dirtyText, editableChildList, structural };
}

const isSkippedFallbackEl = (
  el: Element,
  editable: HTMLElement,
  foreignSurfaces: T.ForeignSurfaceRegistry
): boolean =>
  hasAttr(el, 'data-editor-void') ||
  hasAttr(el, 'data-editor-spacer') ||
  isIgnoredMutationTarget(editable, foreignSurfaces, el);

const collectOwnedTextIn = (
  root: Node,
  editable: HTMLElement,
  foreignSurfaces: T.ForeignSurfaceRegistry,
  expectedText: string
): string => {
  let out = '';
  const walk = (n: Node) => {
    if (n.nodeType === 3) {
      out += readLogicalLeafText(n as Text, expectedText).text;
      return;
    }
    if (n.nodeType !== 1) return;
    const el = n as Element;
    if (isSkippedFallbackEl(el, editable, foreignSurfaces)) return;
    for (const ch of el.childNodes) walk(ch);
  };
  walk(root);
  return out;
};

/**
 * Walks a dirty block element (including nested blocks like blockquotes/table cells and multi-leaf paragraphs)
 * and maps each leaf-owned DOM subtree back to its model leaf path and owned text, excluding chrome/widgets/placeholders.
 */
export function collectLeafOwnedDomTexts(
  blockEl: HTMLElement,
  blockModel: C.Descendant,
  blockIndex: number,
  editable: HTMLElement,
  foreignSurfaces: T.ForeignSurfaceRegistry,
  blockAt: (index: number) => C.Descendant | null,
  editor: C.Editor,
  root: string | undefined
): ReadonlyArray<{
  readonly leaf: C.TextNode;
  readonly path: C.Path;
  readonly text: string;
}> {
  const out: Array<{
    readonly leaf: C.TextNode;
    readonly path: C.Path;
    readonly text: string;
  }> = [];
  const seen = new Set<string>();
  const record = (path: C.Path, text: string) => {
    const key = path.join(',');
    if (seen.has(key)) return;
    const node = C.nodeGet(editor, path, root);
    if (!C.isTextNode(node)) return;
    seen.add(key);
    out.push({ leaf: node, path, text });
  };

  // Single-leaf plain block fast case (handles browser swapping Text node with <br> or splitting Text nodes).
  if (
    C.isElementNode(blockModel) &&
    blockModel.children.length === 1 &&
    C.isTextNode(blockModel.children[0]) &&
    !editor.state.schema.isVoid(blockModel) &&
    !editor.state.schema.getElementBehavior(blockModel).readOnly
  ) {
    const content = getContentContainer(blockEl);
    record(
      [blockIndex, 0],
      collectOwnedTextIn(
        content,
        editable,
        foreignSurfaces,
        blockModel.children[0].text
      )
    );
    return out;
  }

  const keyToPath = new Map<string, C.Path>();
  for (const [leaf, rel] of C.nodeTexts([blockModel])) {
    const k = C.nodeKey(editor, leaf, root);
    if (k !== undefined) {
      keyToPath.set(String(k), [blockIndex, ...rel.slice(1)]);
    }
  }

  // Multi-leaf / nested block walk: map each owned text host by key (or fallback to fromDOMPoint).
  const leafBuckets = new Map<string, { path: C.Path; text: string }>();
  const visit = (node: Node) => {
    if (node.nodeType === 3) {
      if (isIgnoredMutationTarget(editable, foreignSurfaces, node)) return;
      const pt = fromDOMPoint(editable, blockAt, node, 0);
      if (!pt) return;
      const key = pt.path.join(',');
      const slice = getDeco()?.slice(node);
      const leaf = C.nodeGet(editor, pt.path, root);
      const expected = C.isTextNode(leaf)
        ? slice
          ? leaf.text.slice(slice[0], slice[1] ?? leaf.text.length)
          : leaf.text
        : '';
      const logical = readLogicalLeafText(node as Text, expected).text;
      const prev = leafBuckets.get(key);
      if (prev) prev.text += logical;
      else leafBuckets.set(key, { path: pt.path, text: logical });
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    if (isSkippedFallbackEl(el, editable, foreignSurfaces)) return;
    if (
      el !== blockEl &&
      getAttr(el, 'data-editor-node') === 'element' &&
      !editor.state.schema.isVoid(getAttr(el, 'data-node-type') ?? '')
    ) {
      const pt = fromDOMPoint(editable, blockAt, el, 0);
      if (pt) {
        const parentNode = C.nodeGet(editor, pt.path.slice(0, -1), root);
        if (
          C.isElementNode(parentNode) &&
          parentNode.children.length === 1 &&
          C.isTextNode(parentNode.children[0]) &&
          !editor.state.schema.getElementBehavior(parentNode).readOnly
        ) {
          const owned = collectOwnedTextIn(
            getContentContainer(el as HTMLElement),
            editable,
            foreignSurfaces,
            parentNode.children[0].text
          );
          leafBuckets.set(pt.path.join(','), { path: pt.path, text: owned });
          return;
        }
      }
    }
    if (getAttr(el, 'data-editor-node') === 'text') {
      const attrKey = getAttr(el, 'data-editor-node-key');
      const keyPath = attrKey ? keyToPath.get(attrKey) : undefined;
      let path = keyPath;
      if (!path) {
        const firstText =
          el.querySelector('[data-editor-string]')?.firstChild ?? el.firstChild;
        path = firstText
          ? fromDOMPoint(editable, blockAt, firstText, 0)?.path
          : undefined;
      }
      if (path) {
        const key = path.join(',');
        const leaf = C.nodeGet(editor, path, root);
        const owned = collectOwnedTextIn(
          el,
          editable,
          foreignSurfaces,
          C.isTextNode(leaf) ? leaf.text : ''
        );
        const prev = leafBuckets.get(key);
        if (prev) prev.text += owned;
        else leafBuckets.set(key, { path, text: owned });
        return;
      }
    }
    for (const ch of el.childNodes) visit(ch);
  };
  const content = getContentContainer(blockEl);
  const visitedContent = content.isConnected && blockEl.contains(content);
  if (visitedContent) visit(content);
  for (const sliceEl of blockEl.querySelectorAll<HTMLElement>(
    '[data-editor-content-slice="true"]'
  )) {
    if (
      sliceEl.closest('[data-widget-key]') === blockEl &&
      (!visitedContent || !content.contains(sliceEl))
    ) {
      visit(
        sliceEl.style.display === 'none' && sliceEl.parentElement
          ? sliceEl.parentElement
          : sliceEl
      );
    }
  }
  for (const { path, text } of leafBuckets.values()) record(path, text);
  return out;
}
