import {
  type Editor,
  hasEdits,
  isElementNode,
  isTextNode,
  type NodeJSON,
  type NodeKey,
  rangeOf,
  type Receipt,
  selectionOf,
  valueOf,
} from '../core';
import { selectionRoot } from '../core/tree-selection';
import { getActiveElement, type Mounted, mountedOf } from '../dom';
import type { TestRange } from './hyperscript-core';

/** Canonical identifiers for the 8 synchronous in-engine editor physics checks. */
export const PHYSICS_CHECK_IDS = [
  'schema-closure',
  'step-invertibility',
  'model-dom-parity',
  'selection-legality-roundtrip',
  'focus-continuity',
  'caret-visibility',
  'overlay-hygiene',
  'scroll-jump',
] as const;

/** Identifier for one of the 8 synchronous in-engine editor physics checks. */
export type PhysicsCheckId = (typeof PHYSICS_CHECK_IDS)[number];

/** Single invariant violation detected by an in-engine physics check. */
export interface PhysicsViolation {
  readonly check: PhysicsCheckId;
  readonly detail: string;
  readonly reason?: string;
  readonly signature: string;
}

/** Viewport coordinates and occlusion state measured for a collapsed editor caret. */
export interface PhysicsCaretGeometry {
  readonly bottom: number;
  readonly collapsed: boolean;
  readonly inViewport: boolean;
  readonly left: number;
  readonly occluded: boolean;
  readonly occludedBy?: string;
  readonly right: number;
  readonly top: number;
  readonly viewportHeight: number;
  readonly viewportWidth: number;
}

/** Configuration for selecting checks and thresholds when running `checkPhysics()`. */
export interface PhysicsCheckOptions {
  readonly checks?: readonly PhysicsCheckId[];
  readonly expectFocus?: boolean;
  readonly includeLayout?: boolean;
  readonly scrollJumpThresholdPx?: number;
  readonly strictStepInvertibility?: boolean;
}

/** Synchronous snapshot of editor DOM parity, selection, focus, layout, and violations returned by `checkPhysics()`. */
export interface PhysicsCheckReport {
  readonly activeElementInsideEditor: boolean;
  readonly activeElementTag: string;
  readonly caret: PhysicsCaretGeometry | null;
  readonly checked: readonly PhysicsCheckId[];
  readonly domBlocks: ReadonlyArray<{
    readonly index: number;
    readonly model: string;
    readonly text: string;
  }>;
  readonly domSelection: TestRange | null;
  readonly domText: string;
  readonly durationMs: number;
  readonly editable: boolean;
  readonly modelBacked: boolean;
  readonly modelSelection: TestRange | null;
  readonly modelText: string;
  readonly ok: boolean;
  readonly openOverlayCount: number;
  readonly violations: readonly PhysicsViolation[];
}

export interface PhysicsContext {
  readonly editable: HTMLElement;
  readonly editor: Editor;
  readonly getDOMSelection: () => TestRange | null;
  readonly getInputState: () => {
    readonly modelOwnedDOMCoverageSelection?: boolean;
    readonly pendingDOMSelectionImport?: boolean;
  };
  readonly getModelRange: () => TestRange | null;
  readonly isComposing: () => boolean;
  readonly isVirtualized: boolean;
  readonly root?: string;
}

const DEFAULT_SCROLL_JUMP_THRESHOLD_PX = 160;
const EXPLICIT_SCROLL_WINDOW_MS = 250;
const VIOLATION_RING_CAP = 64;
const PARITY_FULL_SCAN_CAP = 128;

function nowMs(): number {
  return typeof performance !== 'undefined' &&
    typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function selectionKey(selection: TestRange | null): string {
  if (!selection) return 'null';
  const a = `${selection.anchor.path.join('.')}:${selection.anchor.offset}`;
  const f = `${selection.focus.path.join('.')}:${selection.focus.offset}`;
  return `${a}|${f}`;
}

/** Collects plain selectable text from a node tree, respecting schema void rules. */
export function collectSchemaNodeText(
  node: NodeJSON | null | undefined,
  schema?: Editor['state']['schema']
): string {
  if (!node) return '';
  if (isTextNode(node)) return node.text;
  if (!isElementNode(node)) return '';
  if (schema?.nodes[node.type]?.void) return '';
  let out = '';
  for (const child of node.children) {
    out += collectSchemaNodeText(child, schema);
  }
  return out;
}

function getScrollAnchor(editable: HTMLElement): {
  readonly scrollTop: number;
  readonly winScrollY: number;
} {
  const doc = editable.ownerDocument;
  const win = doc.defaultView;
  let scrollTop = editable.scrollTop || 0;
  let cur: HTMLElement | null = editable.parentElement;
  while (cur && cur !== doc.body && cur !== doc.documentElement) {
    if (cur.scrollHeight > cur.clientHeight + 2 && cur.scrollTop > 0) {
      ({ scrollTop } = cur);
      break;
    }
    cur = cur.parentElement;
  }
  return {
    scrollTop,
    winScrollY: win?.scrollY ?? 0,
  };
}

function countVisibleOverlays(doc: Document): number {
  const win = doc.defaultView;
  const candidates = Array.from(
    doc.querySelectorAll(
      '[role="dialog"], [role="menu"], [role="listbox"], [data-popover-open="true"]'
    )
  ).filter((node) => {
    if (!(node instanceof HTMLElement)) return false;
    const style = win?.getComputedStyle(node);
    if (
      style &&
      (style.display === 'none' ||
        style.visibility === 'hidden' ||
        Number.parseFloat(style.opacity) <= 0.01)
    ) {
      return false;
    }
    const rect = node.getBoundingClientRect();
    return rect.width > 1 && rect.height > 1;
  });
  return candidates.filter(
    (node) =>
      !candidates.some((other) => other !== node && other.contains(node))
  ).length;
}

function isOverlayElement(node: Element): boolean {
  const role = node.getAttribute('role');
  return (
    role === 'toolbar' ||
    role === 'dialog' ||
    role === 'menu' ||
    role === 'listbox' ||
    node.hasAttribute('data-floating-toolbar') ||
    node.hasAttribute('data-radix-popper-content-wrapper') ||
    node.getAttribute('data-overlay') === 'true'
  );
}

function measureCollapsedCaret(
  editable: HTMLElement
): PhysicsCaretGeometry | null {
  const doc = editable.ownerDocument;
  const win = doc.defaultView;
  if (!win) return null;
  const edRect = editable.getBoundingClientRect();
  if (edRect.width <= 0 || edRect.height <= 0) return null;

  const domSel = win.getSelection?.();
  if (
    !domSel ||
    domSel.rangeCount === 0 ||
    !domSel.isCollapsed ||
    !domSel.anchorNode ||
    !editable.contains(domSel.anchorNode)
  ) {
    return null;
  }

  let rect: DOMRect | null = null;
  try {
    const range = doc.createRange();
    range.setStart(domSel.anchorNode, domSel.anchorOffset);
    range.setEnd(domSel.anchorNode, domSel.anchorOffset);
    const bounding = range.getBoundingClientRect();
    if (bounding.width > 0 || bounding.height > 0) {
      rect = bounding;
    } else {
      const clientRects = range.getClientRects();
      if (clientRects.length > 0 && clientRects[0]) {
        rect = clientRects[0];
      }
    }
  } catch {
    rect = null;
  }

  if (!rect) {
    const anchorEl =
      domSel.anchorNode.nodeType === 1
        ? (domSel.anchorNode as HTMLElement)
        : domSel.anchorNode.parentElement;
    if (!anchorEl) return null;
    const elRect = anchorEl.getBoundingClientRect();
    const style = win.getComputedStyle(anchorEl);
    const padLeft = Number.parseFloat(style.paddingLeft) || 0;
    const padTop = Number.parseFloat(style.paddingTop) || 0;
    const lineH =
      Number.parseFloat(style.lineHeight) ||
      Number.parseFloat(style.fontSize) ||
      16;
    rect = new DOMRect(
      elRect.left + padLeft,
      elRect.top + padTop,
      1,
      Math.min(Math.max(lineH, 8), Math.max(elRect.height, 8))
    );
  }

  const vw = win.innerWidth;
  const vh = win.innerHeight;
  const inViewport =
    rect.bottom > 0 &&
    rect.top >= -4 &&
    rect.top < vh &&
    rect.bottom <= vh + 4 &&
    rect.left >= -4 &&
    rect.right <= vw + 4;

  let occluded = false;
  let occludedBy: string | undefined;
  if (inViewport && typeof doc.elementsFromPoint === 'function') {
    const cx = Math.min(
      Math.max(rect.left + Math.max(1, rect.width / 2), 1),
      Math.max(1, vw - 1)
    );
    const cy = Math.min(
      Math.max(rect.top + Math.max(2, rect.height / 2), 1),
      Math.max(1, vh - 1)
    );
    const hits = doc.elementsFromPoint(cx, cy);
    for (const hit of hits) {
      if (hit === editable) break;
      if (hit.contains(editable)) break;
      const insideEditor = editable.contains(hit);
      if (insideEditor && !isOverlayElement(hit)) break;
      if (domSel.anchorNode && hit.contains(domSel.anchorNode)) break;
      const style = win.getComputedStyle(hit);
      if (
        style.visibility === 'hidden' ||
        style.display === 'none' ||
        Number.parseFloat(style.opacity) <= 0.05
      ) {
        continue;
      }
      const isSiteShellChrome =
        hit.tagName === 'HEADER' ||
        hit.tagName === 'NAV' ||
        Boolean(hit.closest('header, nav, [data-site-header]'));
      if (isSiteShellChrome && !isOverlayElement(hit)) continue;
      const isTransparentPassthrough =
        style.pointerEvents === 'none' &&
        (style.backgroundColor === 'rgba(0, 0, 0, 0)' ||
          style.backgroundColor === 'transparent');
      if (isTransparentPassthrough) continue;
      occluded = true;
      const role = hit.getAttribute('role');
      occludedBy = `${hit.tagName.toLowerCase()}${hit.id ? `#${hit.id}` : ''}${role ? `[role=${role}]` : ''}`;
      break;
    }
  }

  return {
    bottom: Math.round(rect.bottom),
    collapsed: true,
    inViewport,
    left: Math.round(rect.left),
    occluded,
    ...(occludedBy ? { occludedBy } : {}),
    right: Math.round(rect.right),
    top: Math.round(rect.top),
    viewportHeight: vh,
    viewportWidth: vw,
  };
}

function collectTextHostText(node: Node, editable: HTMLElement): string {
  if (node.nodeType === 3) {
    return (node.nodeValue ?? '').replaceAll('\uFEFF', '');
  }
  if (node.nodeType !== 1) return '';
  const el = node as Element;
  if (el.hasAttribute('data-editor-placeholder')) return '';
  if (el !== editable && el.getAttribute('data-editor') === 'true') return '';
  const rawLen = el.hasAttribute('data-editor-string')
    ? el.getAttribute('data-editor-length')
    : null;
  let out = '';
  for (let child = el.firstChild; child; child = child.nextSibling) {
    out += collectTextHostText(child, editable);
  }
  if (rawLen !== null) {
    const len = Number.parseInt(rawLen, 10);
    if (Number.isFinite(len)) {
      out = out.slice(0, len);
    }
  }
  return out;
}

function collectBlockDomText(node: Element, editable: HTMLElement): string {
  let out = '';
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 3) {
      out += (child.nodeValue ?? '').replaceAll('\uFEFF', '');
      continue;
    }
    if (child.nodeType !== 1) continue;
    const el = child as Element;
    if (el !== editable && el.getAttribute('data-editor') === 'true') continue;
    if (el.getAttribute('data-editor-node') === 'text') {
      out += collectTextHostText(el, editable);
    } else {
      out += collectBlockDomText(el, editable);
    }
  }
  return out;
}

function collectTopLevelBlockElements(
  container: Element,
  editable: HTMLElement,
  mounted: Mounted | null,
  out: HTMLElement[]
): void {
  for (
    let child = container.firstElementChild;
    child;
    child = child.nextElementSibling
  ) {
    if (child !== editable && child.getAttribute('data-editor') === 'true') {
      continue;
    }
    if (child.getAttribute('aria-hidden') === 'true') {
      continue;
    }
    if (child instanceof HTMLElement) {
      if (child.hasAttribute('data-editor-node-key')) {
        out.push(child);
        continue;
      }
      if (mounted) {
        const hit = mounted.closest(child);
        if (hit && hit[1] === child) {
          out.push(child);
          continue;
        }
      }
    }
    collectTopLevelBlockElements(child, editable, mounted, out);
  }
}

function rootBlocks(editor: Editor, root?: string): readonly NodeJSON[] {
  const json = valueOf(editor);
  if (root && root !== 'main') {
    return json.roots && Object.hasOwn(json.roots, root)
      ? (json.roots[root] ?? [])
      : [];
  }
  return json.children;
}

function readDomBlocks(
  ctx: PhysicsContext,
  focusBlockIndex: number | null,
  touchedBlockIndices: ReadonlySet<number>
): {
  readonly domBlockCount: number;
  readonly domBlocks: ReadonlyArray<{
    readonly index: number;
    readonly model: string;
    readonly text: string;
  }>;
  readonly domText: string;
  readonly modelText: string;
  readonly totalModelBlocks: number;
} {
  const { editable, editor, root } = ctx;
  const { doc, schema } = editor.state;
  const blocks = rootBlocks(editor, root);
  const totalModelBlocks = blocks.length;

  const mounted = mountedOf(editor, {
    root: root === 'main' ? undefined : root,
  });

  const resolveIndex = (el: HTMLElement, domPos: number): number => {
    const key =
      (el.getAttribute('data-editor-node-key') as NodeKey | null) ??
      mounted?.closest(el)?.[0] ??
      null;
    if (key) {
      const hit = doc.node(key);
      const located = hit ? doc.path(hit.at) : null;
      if (located && located.path.length === 1) return located.path[0];
    }
    return domPos;
  };

  const elements: HTMLElement[] = [];
  collectTopLevelBlockElements(editable, editable, mounted, elements);
  const domBlockCount = elements.length;
  let inspected: Array<{ readonly el: HTMLElement; readonly index: number }>;

  if (!ctx.isVirtualized && domBlockCount > PARITY_FULL_SCAN_CAP) {
    const samplePositions = new Set<number>([
      0,
      Math.max(0, domBlockCount - 1),
    ]);
    if (
      focusBlockIndex !== null &&
      focusBlockIndex >= 0 &&
      focusBlockIndex < domBlockCount
    ) {
      samplePositions.add(focusBlockIndex);
    }
    for (const idx of touchedBlockIndices) {
      if (idx >= 0 && idx < domBlockCount) samplePositions.add(idx);
    }
    inspected = [];
    for (const pos of samplePositions) {
      const el = elements[pos];
      if (el) inspected.push({ el, index: resolveIndex(el, pos) });
    }
  } else {
    inspected = elements.map((el, pos) => ({
      el,
      index: resolveIndex(el, pos),
    }));
  }

  const domBlocks = inspected.map(({ el, index }) => {
    const modelNode = blocks[index] ?? null;
    return {
      index,
      model: collectSchemaNodeText(modelNode, schema),
      text: collectBlockDomText(el, editable),
    };
  });

  const modelText =
    domBlocks.length > 0
      ? domBlocks.map((b) => b.model).join('\n')
      : blocks
          .slice(0, PARITY_FULL_SCAN_CAP)
          .map((b) => collectSchemaNodeText(b, schema))
          .join('\n');

  const domText =
    domBlocks.length > 0
      ? domBlocks.map((b) => b.text).join('\n')
      : (editable.textContent ?? '').replaceAll('\uFEFF', '');

  return { domBlockCount, domBlocks, domText, modelText, totalModelBlocks };
}

function checkStepInvertibilityOnReceipt(
  receipt: Receipt
): PhysicsViolation | null {
  if (!hasEdits(receipt)) return null;
  const docSteps = receipt.change.steps.filter((s) => s.kind !== 'selection');
  if (docSteps.length === 0) return null;
  if (receipt.change.inverse.length === 0) {
    return {
      check: 'step-invertibility',
      detail: `Commit v${receipt.after.version} produced ${docSteps.length} document steps with no inverse steps`,
      reason: 'missing-inverse',
      signature: `step-invertibility:missing-inverse:${docSteps[0]?.kind ?? 'unknown'}`,
    };
  }
  return null;
}

export interface PhysicsMonitor {
  readonly check: (options?: PhysicsCheckOptions) => PhysicsCheckReport;
  readonly clearViolations: () => void;
  readonly getViolations: () => PhysicsViolation[];
  readonly noteBlur: () => void;
  readonly noteExplicitScroll: () => void;
  readonly noteFocus: () => void;
  readonly noteOutsidePointerDown: () => void;
  readonly onCommit: (receipt: Receipt) => readonly PhysicsViolation[];
  readonly recordBaselineScroll: () => void;
}

/** Creates a synchronous in-engine physics monitor bound to a mounted editor handle. */
export function createPhysicsMonitor(
  ctx: PhysicsContext,
  onViolation?: (violation: PhysicsViolation) => void
): PhysicsMonitor {
  const violationsRing: PhysicsViolation[] = [];
  const touchedBlockIndices = new Set<number>();
  let lastReceipt: Receipt | null = null;
  let lastStepInvertViolation: PhysicsViolation | null = null;
  let lastScrollJumpViolation: PhysicsViolation | null = null;
  let lastFocusViolation: PhysicsViolation | null = null;
  let scrollBaseline: {
    readonly scrollTop: number;
    readonly winScrollY: number;
  } | null = null;
  let lastExplicitScrollAt: number | null = null;
  let lastOutsidePointerAt: number | null = null;
  let hadFocusInsideEditor = false;

  const isActiveInside = (
    doc: Document
  ): {
    readonly active: Element | null;
    readonly inside: boolean;
  } => {
    const active = getActiveElement(doc);
    const inside = Boolean(
      active && (active === ctx.editable || ctx.editable.contains(active))
    );
    return { active, inside };
  };

  const pushViolation = (violation: PhysicsViolation) => {
    if (violationsRing.length >= VIOLATION_RING_CAP) {
      violationsRing.shift();
    }
    violationsRing.push(violation);
    onViolation?.(violation);
  };

  const checkSchemaClosure = (): PhysicsViolation | null => {
    const issues = ctx.editor.state.schema.validate(valueOf(ctx.editor));
    if (issues.length === 0) return null;
    const msg = issues[0] ?? 'schema validation failed';
    return {
      check: 'schema-closure',
      detail: `Model schema invalid: ${msg}`,
      reason: 'schema-invalid',
      signature: `schema-closure:${msg.slice(0, 60)}`,
    };
  };

  const checkSelectionLegalityAndRoundtrip = (
    activeElementInsideEditor: boolean,
    modelBacked: boolean,
    modelRange: TestRange | null,
    domRange: TestRange | null
  ): PhysicsViolation | null => {
    const rawSel = selectionOf(ctx.editor);
    const selSpan = rangeOf(rawSel);
    if (selSpan) {
      const rawSelRoot = selectionRoot(selSpan);
      const selRoot = rawSelRoot === 'main' ? undefined : rawSelRoot;
      const viewRoot = ctx.root === 'main' ? undefined : ctx.root;
      if (selRoot === viewRoot) {
        const { doc } = ctx.editor.state;
        const size = doc.size(ctx.root);
        for (const pt of [selSpan.anchor, selSpan.focus]) {
          if (pt.pos < 0 || pt.pos > size || !doc.path(pt)) {
            return {
              check: 'selection-legality-roundtrip',
              detail: `Illegal model selection ${selectionKey(modelRange)} outside document`,
              reason: 'illegal-selection',
              signature: 'selection-legality:illegal-point',
            };
          }
        }
      }
    }

    if (
      activeElementInsideEditor &&
      !modelBacked &&
      !ctx.isComposing() &&
      ctx.getInputState().pendingDOMSelectionImport !== true
    ) {
      const { doc } = ctx.editor.state;
      const toPositions = (
        range: TestRange | null
      ): readonly [number, number] | null => {
        if (!range) return null;
        const a = doc.point(range.anchor.path, range.anchor.offset, ctx.root);
        const f = doc.point(range.focus.path, range.focus.offset, ctx.root);
        return a && f ? [a.pos, f.pos] : null;
      };
      const mPos = toPositions(modelRange);
      const dPos = toPositions(domRange);
      const same =
        mPos && dPos
          ? mPos[0] === dPos[0] && mPos[1] === dPos[1]
          : selectionKey(modelRange) === selectionKey(domRange);
      if (!same) {
        const modelKey = selectionKey(modelRange);
        const domKey = selectionKey(domRange);
        return {
          check: 'selection-legality-roundtrip',
          detail: `Selection round-trip mismatch: model=${modelKey} vs dom=${domKey}`,
          reason: 'roundtrip-mismatch',
          signature: 'selection-roundtrip:mismatch',
        };
      }
    }

    return null;
  };

  const onCommit = (receipt: Receipt): readonly PhysicsViolation[] => {
    lastReceipt = receipt;
    const found: PhysicsViolation[] = [];
    const docChanged = hasEdits(receipt);

    if (docChanged) {
      if (touchedBlockIndices.size > 32) touchedBlockIndices.clear();
      const { doc } = receipt.after;
      for (const key of receipt.dirty) {
        const hit = doc.node(key);
        const located = hit ? doc.path(hit.at) : null;
        if (located && typeof located.path[0] === 'number') {
          touchedBlockIndices.add(located.path[0]);
        }
      }

      const invertViolation = checkStepInvertibilityOnReceipt(receipt);
      if (invertViolation) {
        lastStepInvertViolation = invertViolation;
        found.push(invertViolation);
        pushViolation(invertViolation);
      }
    }

    const doc = ctx.editable.ownerDocument;
    const { active, inside } = isActiveInside(doc);
    if (
      hadFocusInsideEditor &&
      docChanged &&
      ctx.editable.isContentEditable &&
      !inside &&
      receipt.change.origin !== 'remote' &&
      receipt.changes.length > 0 &&
      (lastOutsidePointerAt === null || nowMs() - lastOutsidePointerAt > 150) &&
      active === doc.body
    ) {
      lastFocusViolation = {
        check: 'focus-continuity',
        detail: `Focus dropped to body during local commit v${receipt.after.version}`,
        reason: 'focus-dropped-to-body',
        signature: 'focus-continuity:dropped-to-body',
      };
      found.push(lastFocusViolation);
      pushViolation(lastFocusViolation);
      hadFocusInsideEditor = false;
    } else if (inside) {
      hadFocusInsideEditor = true;
      lastFocusViolation = null;
    }

    return found;
  };

  const check = (options: PhysicsCheckOptions = {}): PhysicsCheckReport => {
    const start = nowMs();
    const includeLayout = options.includeLayout !== false;
    const enabled = new Set<PhysicsCheckId>(
      options.checks ??
        (includeLayout
          ? PHYSICS_CHECK_IDS
          : [
              'schema-closure',
              'step-invertibility',
              'model-dom-parity',
              'selection-legality-roundtrip',
              'focus-continuity',
            ])
    );

    const doc = ctx.editable.ownerDocument;
    const { active, inside: activeElementInsideEditor } = isActiveInside(doc);
    if (activeElementInsideEditor) {
      hadFocusInsideEditor = true;
    }
    const activeElementTag = active
      ? `${active.tagName.toLowerCase()}${active.id ? `#${active.id}` : ''}`
      : 'none';
    const rawSel = selectionOf(ctx.editor);
    const modelBacked =
      (rawSel !== null &&
        rawSel.kind !== 'text' &&
        rawSel.kind !== 'multi-range') ||
      ctx.editable.getAttribute('data-editor-viewport-selection') ===
        'viewport-backed' ||
      Boolean(
        ctx.editable.querySelector(
          '[data-editor-view-selection="true"], [data-editor-selection-mode="node"]'
        )
      ) ||
      ctx.getInputState().modelOwnedDOMCoverageSelection === true;

    const modelSelection = ctx.getModelRange();
    const focusBlockIndex = modelSelection?.focus.path[0] ?? null;
    const { domBlockCount, domBlocks, domText, modelText, totalModelBlocks } =
      readDomBlocks(ctx, focusBlockIndex, touchedBlockIndices);
    const domSelection = ctx.getDOMSelection();
    const openOverlayCount =
      includeLayout && enabled.has('overlay-hygiene')
        ? countVisibleOverlays(doc)
        : 0;
    const caret =
      includeLayout && enabled.has('caret-visibility')
        ? measureCollapsedCaret(ctx.editable)
        : null;

    const violations: PhysicsViolation[] = [];
    const checked: PhysicsCheckId[] = [];

    if (enabled.has('schema-closure')) {
      checked.push('schema-closure');
      const v = checkSchemaClosure();
      if (v) violations.push(v);
    }

    if (enabled.has('step-invertibility')) {
      checked.push('step-invertibility');
      if (options.strictStepInvertibility && lastReceipt) {
        const strictV = checkStepInvertibilityOnReceipt(lastReceipt);
        if (strictV) lastStepInvertViolation = strictV;
      }
      if (lastStepInvertViolation) {
        violations.push(lastStepInvertViolation);
      }
    }

    if (enabled.has('model-dom-parity')) {
      checked.push('model-dom-parity');
      if (!ctx.isComposing()) {
        if (
          !ctx.isVirtualized &&
          domBlockCount > 0 &&
          domBlockCount !== totalModelBlocks
        ) {
          violations.push({
            check: 'model-dom-parity',
            detail: `Mounted DOM block count (${domBlockCount}) differs from model block count (${totalModelBlocks})`,
            reason: 'block-count-mismatch',
            signature: 'model-dom-parity:block-count-mismatch',
          });
        } else if (domBlocks.length > 0) {
          const mismatch = domBlocks.find((b) => b.text !== b.model);
          if (mismatch) {
            violations.push({
              check: 'model-dom-parity',
              detail: `Block ${mismatch.index} DOM="${mismatch.text.slice(0, 60)}" vs model="${mismatch.model.slice(0, 60)}"`,
              reason: 'block-mismatch',
              signature: 'model-dom-parity:block-mismatch',
            });
          }
        } else if (domText !== modelText) {
          violations.push({
            check: 'model-dom-parity',
            detail: `DOM="${domText.slice(0, 60)}" vs model="${modelText.slice(0, 60)}"`,
            reason: 'text-mismatch',
            signature: 'model-dom-parity:text-mismatch',
          });
        }
      }
    }

    if (enabled.has('selection-legality-roundtrip')) {
      checked.push('selection-legality-roundtrip');
      const v = checkSelectionLegalityAndRoundtrip(
        activeElementInsideEditor,
        modelBacked,
        modelSelection,
        domSelection
      );
      if (v) violations.push(v);
    }

    if (enabled.has('focus-continuity')) {
      checked.push('focus-continuity');
      if (
        options.expectFocus &&
        ctx.editable.isContentEditable &&
        !activeElementInsideEditor
      ) {
        violations.push({
          check: 'focus-continuity',
          detail: `Focus escaped editor root (activeElement=${activeElementTag})`,
          reason: 'focus-escaped',
          signature: `focus-continuity:escaped:${activeElementTag}`,
        });
      } else if (lastFocusViolation && options.expectFocus !== false) {
        violations.push(lastFocusViolation);
      }
    }

    if (enabled.has('caret-visibility') && includeLayout) {
      checked.push('caret-visibility');
      if (activeElementInsideEditor && caret && caret.collapsed) {
        if (!caret.inViewport) {
          violations.push({
            check: 'caret-visibility',
            detail: `Collapsed caret rect (${caret.left},${caret.top}..${caret.right},${caret.bottom}) outside viewport (${caret.viewportWidth}x${caret.viewportHeight})`,
            reason: 'offscreen',
            signature: 'caret-visibility:offscreen',
          });
        } else if (caret.occluded) {
          violations.push({
            check: 'caret-visibility',
            detail: `Collapsed caret at (${caret.left},${caret.top}) occluded by ${caret.occludedBy ?? 'floating overlay'}`,
            reason: 'occluded',
            signature: `caret-visibility:occluded:${caret.occludedBy ?? 'overlay'}`,
          });
        }
      }
    }

    if (enabled.has('overlay-hygiene') && includeLayout) {
      checked.push('overlay-hygiene');
      if (openOverlayCount > 1) {
        violations.push({
          check: 'overlay-hygiene',
          detail: `Multiple simultaneous open overlays (${openOverlayCount}) detected`,
          reason: 'multi-overlay',
          signature: `overlay-hygiene:multi:${openOverlayCount}`,
        });
      }
    }

    if (enabled.has('scroll-jump') && includeLayout) {
      checked.push('scroll-jump');
      const threshold =
        options.scrollJumpThresholdPx ?? DEFAULT_SCROLL_JUMP_THRESHOLD_PX;
      const cur = getScrollAnchor(ctx.editable);
      if (scrollBaseline === null) {
        scrollBaseline = cur;
      } else if (
        lastExplicitScrollAt !== null &&
        nowMs() - lastExplicitScrollAt <= EXPLICIT_SCROLL_WINDOW_MS
      ) {
        scrollBaseline = cur;
      } else {
        const maxDelta = Math.max(
          Math.abs(cur.winScrollY - scrollBaseline.winScrollY),
          Math.abs(cur.scrollTop - scrollBaseline.scrollTop)
        );
        if (maxDelta > threshold) {
          lastScrollJumpViolation = {
            check: 'scroll-jump',
            detail: `Unexpected scroll jump of ${Math.round(maxDelta)}px`,
            reason: 'unexpected-scroll-jump',
            signature: `scroll-jump:${Math.round(maxDelta / 50) * 50}`,
          };
          pushViolation(lastScrollJumpViolation);
        }
      }
      if (lastScrollJumpViolation) {
        violations.push(lastScrollJumpViolation);
      }
    }

    return {
      activeElementInsideEditor,
      activeElementTag,
      caret,
      checked,
      domBlocks,
      domSelection,
      domText,
      durationMs: Math.round((nowMs() - start) * 1000) / 1000,
      editable: ctx.editable.isContentEditable,
      modelBacked,
      modelSelection,
      modelText,
      ok: violations.length === 0,
      openOverlayCount,
      violations,
    };
  };

  return {
    check,
    clearViolations: () => {
      violationsRing.length = 0;
      lastStepInvertViolation = null;
      lastScrollJumpViolation = null;
      lastFocusViolation = null;
      scrollBaseline = null;
    },
    getViolations: () => [...violationsRing],
    noteBlur: () => {
      hadFocusInsideEditor = false;
    },
    noteExplicitScroll: () => {
      lastExplicitScrollAt = nowMs();
      scrollBaseline = null;
    },
    noteFocus: () => {
      hadFocusInsideEditor = true;
      lastFocusViolation = null;
      if (scrollBaseline === null) {
        scrollBaseline = getScrollAnchor(ctx.editable);
      }
    },
    noteOutsidePointerDown: () => {
      lastOutsidePointerAt = nowMs();
      hadFocusInsideEditor = false;
    },
    onCommit,
    recordBaselineScroll: () => {
      scrollBaseline = getScrollAnchor(ctx.editable);
    },
  };
}
