import type { ChangeSet, ExactEffect } from '../../../core/contracts';
import type { Commit, Descendant, NodeKey, Point } from '../../../core/types';
import type {
  BlockBreak,
  BreakSlot,
  FragmentPort,
  VerticalCrossContext,
} from '../../../dom/contracts';
import { FRAGMENT_BREAK_ATTR } from '../../../dom/fragments';
import { fromDOMPoint } from '../../../dom/input/points';
import { caretPointFromCoords } from '../../../dom/pointer';
import { readDOMSelectionRange } from '../../../dom/selection-writes';

const FRAGMENT_BREAK_BLOCK_ATTR = 'data-editor-fragment-break-block';
const FRAGMENT_HYPHEN_ATTR = 'data-editor-break-hyphen';
const CHROME_IGNORE_ATTR = 'data-editor-root-chrome-ignore';
const CUT_BAND_ATTR = 'data-editor-fragment-cut-band';

/** Returns true when `node` is any FragmentPort-owned inline artifact. */
export const isFragmentArtifactNode = (
  node: Node | null | undefined
): boolean =>
  Boolean(
    node &&
    node.nodeType === 1 &&
    ((node as Element).getAttribute(FRAGMENT_BREAK_ATTR) === 'true' ||
      (node as Element).getAttribute(FRAGMENT_HYPHEN_ATTR) === 'true')
  );

function isInsideIgnoredFragmentSubtree(
  node: Node,
  root: HTMLElement
): boolean {
  let cur: Node | null = node;
  while (cur && cur !== root) {
    if (cur.nodeType === 1) {
      const el = cur as Element;
      if (
        el.getAttribute(FRAGMENT_BREAK_ATTR) === 'true' ||
        el.getAttribute(FRAGMENT_HYPHEN_ATTR) === 'true' ||
        el.getAttribute(CHROME_IGNORE_ATTR) === 'true' ||
        el.getAttribute('contenteditable') === 'false'
      ) {
        return true;
      }
    }
    cur = cur.parentNode;
  }
  return false;
}

function isBreakoutLeafMark(el: Element): boolean {
  const tag = el.tagName;
  if (tag === 'CODE' || tag === 'MARK' || tag === 'SUB' || tag === 'SUP') {
    return true;
  }
  return el instanceof HTMLElement && Boolean(el.style.backgroundColor);
}

function createBreakSpacerElement(
  doc: Document,
  advance: number,
  useBlockDisplay: boolean
): HTMLSpanElement {
  const span = doc.createElement('span');
  span.setAttribute(FRAGMENT_BREAK_ATTR, 'true');
  span.setAttribute(CHROME_IGNORE_ATTR, 'true');
  span.setAttribute('contenteditable', 'false');
  span.setAttribute('aria-hidden', 'true');
  if (useBlockDisplay) {
    span.setAttribute(FRAGMENT_BREAK_BLOCK_ATTR, 'true');
    span.style.display = 'block';
  } else {
    span.style.display = 'inline-block';
    span.style.verticalAlign = 'top';
  }
  span.style.width = '100%';
  span.style.height = `${Math.max(0, Math.round(advance * 2) / 2)}px`;
  span.style.lineHeight = '0';
  span.style.fontSize = '0';
  span.style.pointerEvents = 'none';
  span.style.userSelect = 'none';
  span.style.setProperty('-webkit-user-select', 'none');
  return span;
}

function createHyphenSpanElement(doc: Document): HTMLSpanElement {
  const span = doc.createElement('span');
  span.setAttribute(FRAGMENT_HYPHEN_ATTR, 'true');
  span.setAttribute(CHROME_IGNORE_ATTR, 'true');
  span.setAttribute('contenteditable', 'false');
  span.setAttribute('aria-hidden', 'true');
  span.style.pointerEvents = 'none';
  span.style.userSelect = 'none';
  span.style.setProperty('-webkit-user-select', 'none');
  return span;
}

function usesPreNewlineBreak(blockEl: HTMLElement): boolean {
  const win = blockEl.ownerDocument?.defaultView;
  if (!win?.getComputedStyle) return blockEl.tagName === 'PRE';
  const ws = win.getComputedStyle(blockEl).whiteSpace;
  return ws === 'pre' || ws === 'nowrap';
}

function hasVisibleContainerPaint(blockEl: HTMLElement): boolean {
  const win = blockEl.ownerDocument?.defaultView;
  if (!win?.getComputedStyle) return false;
  const cs = win.getComputedStyle(blockEl);
  const bg = cs.backgroundColor;
  const hasBg =
    Boolean(bg) && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)';
  const hasBorder =
    (Number.parseFloat(cs.borderLeftWidth) || 0) > 0 ||
    (Number.parseFloat(cs.borderRightWidth) || 0) > 0 ||
    (Number.parseFloat(cs.borderTopWidth) || 0) > 0 ||
    (Number.parseFloat(cs.borderBottomWidth) || 0) > 0;
  return hasBg || hasBorder;
}

function computeCutBandClipPath(blockEl: HTMLElement): string | null {
  const spacers = blockEl.querySelectorAll<HTMLElement>(
    `[${FRAGMENT_BREAK_ATTR}="true"]`
  );
  if (spacers.length === 0) return null;

  const box = blockEl.getBoundingClientRect();
  if (box.height <= 0 || box.width <= 0) return null;

  const bands: Array<{ readonly bottom: number; readonly top: number }> = [];
  for (const spacer of spacers) {
    const r = spacer.getBoundingClientRect();
    const top = Math.max(0, Math.round((r.top - box.top) * 2) / 2);
    const bottom = Math.min(
      box.height,
      Math.round((r.bottom - box.top) * 2) / 2
    );
    if (bottom > top + 0.5) {
      bands.push({ bottom, top });
    }
  }
  if (bands.length === 0) return null;
  bands.sort((a, b) => a.top - b.top);

  const pts: string[] = ['0px 0px', '100% 0px'];
  for (const band of bands) {
    pts.push(
      `100% ${band.top}px`,
      `0px ${band.top}px`,
      `0px ${band.bottom}px`,
      `100% ${band.bottom}px`
    );
  }
  pts.push('100% 100%', '0px 100%');
  return `polygon(${pts.join(', ')})`;
}

function clearBlockFragmentsDom(blockEl: HTMLElement): boolean {
  let changed = false;
  const artifacts = blockEl.querySelectorAll(
    `[${FRAGMENT_BREAK_ATTR}="true"], [${FRAGMENT_HYPHEN_ATTR}="true"]`
  );
  if (artifacts.length > 0) {
    for (const node of artifacts) {
      node.remove();
    }
    changed = true;
  }
  if (blockEl.getAttribute(CUT_BAND_ATTR) === 'true') {
    blockEl.style.clipPath = '';
    blockEl.removeAttribute(CUT_BAND_ATTR);
    changed = true;
  }
  if (changed) {
    blockEl.normalize();
  }
  return changed;
}

function applyBlockFragmentsDom(
  blockEl: HTMLElement,
  breaks: readonly BlockBreak[]
): boolean {
  const cleared = clearBlockFragmentsDom(blockEl);
  if (breaks.length === 0) return cleared;

  const doc = blockEl.ownerDocument;
  if (!doc || typeof doc.createTreeWalker !== 'function') return cleared;
  const useBlock = usesPreNewlineBreak(blockEl);
  const textEntries: Array<{
    readonly end: number;
    readonly node: Text;
    readonly start: number;
  }> = [];
  const walker = doc.createTreeWalker(blockEl, 4);
  let cursor = 0;
  let current = walker.nextNode();
  while (current) {
    if (!isInsideIgnoredFragmentSubtree(current, blockEl)) {
      const textNode = current as Text;
      const len = textNode.data.length;
      if (len > 0) {
        textEntries.push({ end: cursor + len, node: textNode, start: cursor });
        cursor += len;
      }
    }
    current = walker.nextNode();
  }
  if (cursor === 0) return cleared;

  // Apply breaks from highest offset downward so earlier text-node offsets stay valid.
  const sorted = [...breaks]
    .filter((b) => b.offset > 0 && b.offset < cursor && b.advance > 0.5)
    .sort((a, b) => b.offset - a.offset);
  if (sorted.length === 0) return cleared;

  let insertedAny = false;
  for (const br of sorted) {
    const entry = textEntries.find(
      (e) => br.offset >= e.start && br.offset < e.end
    );
    if (!entry) continue;
    const localOffset = br.offset - entry.start;
    const targetNode =
      localOffset > 0 ? entry.node.splitText(localOffset) : entry.node;
    const parent = targetNode.parentNode;
    if (!parent) continue;

    const spacer = createBreakSpacerElement(doc, br.advance, useBlock);
    const hyphenEl = br.hyphen ? createHyphenSpanElement(doc) : null;

    // Break out of leaf mark wrappers (`<code>`, `<mark>`, etc.) while preserving single keyed inline elements (`<a>`).
    const parentEl = parent.nodeType === 1 ? (parent as Element) : null;
    if (
      parentEl &&
      parentEl !== blockEl &&
      parentEl.getAttribute('data-editor-node') !== 'element' &&
      isBreakoutLeafMark(parentEl) &&
      parentEl.parentNode
    ) {
      if (localOffset === 0 && targetNode === parentEl.firstChild) {
        if (hyphenEl) parentEl.before(hyphenEl);
        parentEl.before(spacer);
      } else {
        const trailingClone = parentEl.cloneNode(false) as Element;
        let moveNode: ChildNode | null = targetNode;
        while (moveNode) {
          const nextSibling: ChildNode | null = moveNode.nextSibling;
          trailingClone.append(moveNode);
          moveNode = nextSibling;
        }
        parentEl.after(trailingClone);
        trailingClone.before(spacer);
        if (hyphenEl) spacer.before(hyphenEl);
      }
    } else {
      if (hyphenEl) targetNode.before(hyphenEl);
      targetNode.before(spacer);
    }
    insertedAny = true;
  }

  if (insertedAny && hasVisibleContainerPaint(blockEl)) {
    const clip = computeCutBandClipPath(blockEl);
    if (clip) {
      blockEl.style.clipPath = clip;
      blockEl.setAttribute(CUT_BAND_ATTR, 'true');
    }
  }

  return insertedAny || cleared;
}

interface CreateFragmentPortOptions {
  readonly getBlock?: (index: number) => Descendant | null;
  readonly getBlockElement?: (key: NodeKey) => HTMLElement | null;
  readonly getBlockTextLength?: (key: NodeKey) => number | undefined;
  readonly getDocVersion?: () => number;
  readonly isBlockComposing?: (key: NodeKey) => boolean;
  readonly resolveBlockKeyByIndex?: (index: number) => NodeKey | undefined;
  readonly root?: string;
}

/** Extended runtime helpers exposed alongside `FragmentPort` for pagination controllers. */
export interface FragmentPortRuntime extends FragmentPort {
  readonly clearAll: () => void;
  readonly getTotalBreakHeight: (key: NodeKey) => number;
  readonly slots: () => readonly BreakSlot[];
}

function mapBreakOffsetAcrossSplice(
  offset: number,
  spliceAt: number,
  removeCount: number,
  insertCount: number
): number {
  if (offset <= spliceAt) return offset;
  if (removeCount > 0 && offset < spliceAt + removeCount) {
    return spliceAt + insertCount;
  }
  return offset - removeCount + insertCount;
}

function sanitizeMappedBreaks(
  breaks: readonly BlockBreak[],
  blockTextLength: number | undefined
): readonly BlockBreak[] {
  const out: BlockBreak[] = [];
  for (const br of breaks) {
    if (br.offset <= 0) continue;
    if (blockTextLength !== undefined && br.offset >= blockTextLength) continue;
    if (out.at(-1)?.offset === br.offset) continue;
    out.push(br);
  }
  return out;
}

function isChangeSetLike(commit: Commit | ChangeSet): commit is ChangeSet {
  return 'effects' in commit && !('steps' in commit);
}

/**
 * Creates a view-scoped `FragmentPort` owning intra-block page break spacers,
 * synchronous commit offset mapping, IME lease deferral, and proactive vertical crossing.
 */
export function createFragmentPort(
  options: CreateFragmentPortOptions = {}
): FragmentPortRuntime {
  const breaksByKey = new Map<NodeKey, readonly BlockBreak[]>();
  const mountedHosts = new Map<NodeKey, HTMLElement>();
  const rootName = options.root ?? 'main';
  let localDocVersion = 0;

  const getCurrentDocVersion = (): number =>
    options.getDocVersion ? options.getDocVersion() : localDocVersion;

  const updateStoredBreaks = (
    key: NodeKey,
    nextBreaks: readonly BlockBreak[]
  ): void => {
    const cleaned = sanitizeMappedBreaks(
      nextBreaks,
      options.getBlockTextLength?.(key)
    );
    if (cleaned.length === 0) {
      breaksByKey.delete(key);
      const host = mountedHosts.get(key) ?? options.getBlockElement?.(key);
      if (host) clearBlockFragmentsDom(host);
      mountedHosts.delete(key);
    } else {
      breaksByKey.set(key, cleaned);
    }
  };

  const applyEffectToBreaks = (effect: ExactEffect): void => {
    if (effect.unit === 'move') {
      const existing = breaksByKey.get(effect.key);
      if (existing) updateStoredBreaks(effect.key, existing);
      return;
    }

    if ('tombstones' in effect && effect.tombstones) {
      for (const k of effect.tombstones) {
        breaksByKey.delete(k);
        const host = mountedHosts.get(k);
        if (host) clearBlockFragmentsDom(host);
        mountedHosts.delete(k);
      }
    }

    if (
      effect.unit === 'utf16' &&
      effect.before &&
      effect.after &&
      typeof effect.owner !== 'string'
    ) {
      const ownerKey = effect.owner;
      const existing = breaksByKey.get(ownerKey);
      if (!existing) return;
      const spliceAt = effect.before.from;
      const removeCount = Math.max(0, effect.before.to - effect.before.from);
      const insertCount = Math.max(0, effect.after.to - effect.after.from);
      const mapped = existing.map((br) => ({
        ...br,
        offset: mapBreakOffsetAcrossSplice(
          br.offset,
          spliceAt,
          removeCount,
          insertCount
        ),
      }));
      updateStoredBreaks(ownerKey, mapped);
      return;
    }

    if (effect.unit === 'children') {
      for (const [key, existing] of Array.from(breaksByKey)) {
        updateStoredBreaks(key, existing);
      }
    }
  };

  const mapCommit = (commit: Commit | ChangeSet): void => {
    localDocVersion += 1;
    if (breaksByKey.size === 0) return;

    if (isChangeSetLike(commit)) {
      for (const effect of commit.effects) {
        applyEffectToBreaks(effect);
      }
      return;
    }

    for (const step of commit.steps) {
      if ('root' in step && step.root !== undefined && step.root !== rootName) {
        continue;
      }
      if (step.kind === 'spliceText' && step.path.length >= 1) {
        const blockKey = options.resolveBlockKeyByIndex?.(step.path[0]);
        if (!blockKey) continue;
        const existing = breaksByKey.get(blockKey);
        if (!existing) continue;
        const mapped = existing.map((br) => ({
          ...br,
          offset: mapBreakOffsetAcrossSplice(
            br.offset,
            step.offset,
            step.removed.length,
            step.insert.length
          ),
        }));
        updateStoredBreaks(blockKey, mapped);
      } else if (step.kind === 'splitNode' && step.path.length >= 1) {
        const blockKey = options.resolveBlockKeyByIndex?.(step.path[0]);
        if (!blockKey) continue;
        const existing = breaksByKey.get(blockKey);
        if (!existing) continue;
        const splitPos =
          step.path.length === 1 ? step.position : Number.POSITIVE_INFINITY;
        const kept = existing.filter((br) => br.offset < splitPos);
        updateStoredBreaks(blockKey, kept);
      } else if (step.kind === 'joinNodes' && step.path.length >= 1) {
        const blockKey = options.resolveBlockKeyByIndex?.(step.path[0]);
        if (blockKey) updateStoredBreaks(blockKey, []);
      } else if (step.kind === 'spliceChildren' && step.path.length === 0) {
        for (const [key, existing] of Array.from(breaksByKey)) {
          updateStoredBreaks(key, existing);
        }
      }
    }
  };

  const write = (
    next: ReadonlyMap<NodeKey, readonly BlockBreak[]>,
    docVersion: number
  ):
    | { readonly deferred: readonly NodeKey[]; readonly status: 'applied' }
    | { readonly status: 'stale' } => {
    if (docVersion !== getCurrentDocVersion()) {
      return { status: 'stale' };
    }

    const deferred: NodeKey[] = [];
    const seen = new Set<NodeKey>();

    for (const [key, rawBreaks] of next) {
      seen.add(key);
      if (options.isBlockComposing?.(key)) {
        deferred.push(key);
        continue;
      }
      const cleaned = sanitizeMappedBreaks(
        rawBreaks,
        options.getBlockTextLength?.(key)
      );
      const host =
        options.getBlockElement?.(key) ?? mountedHosts.get(key) ?? null;
      if (cleaned.length === 0) {
        breaksByKey.delete(key);
        if (host) clearBlockFragmentsDom(host);
        mountedHosts.delete(key);
      } else {
        breaksByKey.set(key, cleaned);
        if (host) {
          applyBlockFragmentsDom(host, cleaned);
          mountedHosts.set(key, host);
        }
      }
    }

    for (const key of Array.from(breaksByKey.keys())) {
      if (seen.has(key)) continue;
      if (options.isBlockComposing?.(key)) {
        deferred.push(key);
        continue;
      }
      breaksByKey.delete(key);
      const host = mountedHosts.get(key) ?? options.getBlockElement?.(key);
      if (host) clearBlockFragmentsDom(host);
      mountedHosts.delete(key);
    }

    return { deferred, status: 'applied' };
  };

  const crossVertical = (ctx: VerticalCrossContext): Point | null => {
    const spacers = ctx.editable.querySelectorAll<HTMLElement>(
      `[${FRAGMENT_BREAK_ATTR}="true"]`
    );
    if (spacers.length === 0 || !options.getBlock) return null;

    const win = ctx.editable.ownerDocument?.defaultView;
    const range = readDOMSelectionRange(win?.getSelection() ?? null, 0);
    if (!range) return null;
    const caretRect = range.getBoundingClientRect();
    if (
      caretRect.height <= 0 &&
      caretRect.top === 0 &&
      caretRect.bottom === 0
    ) {
      return null;
    }

    const lineStep = Math.max(12, caretRect.height || 18);
    let targetSpacer: DOMRect | null = null;
    let bestDist = lineStep * 1.5;

    for (const spacer of spacers) {
      const r = spacer.getBoundingClientRect();
      if (r.height <= 1) continue;
      const dist = ctx.forward
        ? r.top - caretRect.bottom
        : caretRect.top - r.bottom;
      if (dist >= -lineStep * 0.5 && dist <= bestDist) {
        bestDist = dist;
        targetSpacer = r;
      }
    }
    if (!targetSpacer) return null;

    const targetY = ctx.forward
      ? targetSpacer.bottom + lineStep * 0.5
      : targetSpacer.top - lineStep * 0.5;
    const hit = caretPointFromCoords(
      ctx.editable.ownerDocument,
      ctx.goalX,
      targetY,
      ctx.editable
    );
    return hit
      ? fromDOMPoint(ctx.editable, options.getBlock, hit.node, hit.offset)
      : null;
  };

  const clearAll = (): void => {
    for (const [key, host] of mountedHosts) {
      clearBlockFragmentsDom(host);
      breaksByKey.delete(key);
    }
    mountedHosts.clear();
    breaksByKey.clear();
  };

  return {
    breaksOf: (key) => breaksByKey.get(key),
    clearAll,
    crossVertical,
    destroy: clearAll,
    getTotalBreakHeight: (key) => {
      const list = breaksByKey.get(key);
      if (!list || list.length === 0) return 0;
      let sum = 0;
      for (const br of list) sum += Math.max(0, br.advance);
      return sum;
    },
    mapCommit,
    slots: () => {
      const out: BreakSlot[] = [];
      for (const [key, breaks] of breaksByKey) {
        const host = mountedHosts.get(key) ?? options.getBlockElement?.(key);
        if (host && breaks.length > 0) {
          out.push({ breaks, host, key });
        }
      }
      return out;
    },
    write,
  };
}
