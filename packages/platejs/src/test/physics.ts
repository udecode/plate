import {
  type Commit,
  type CompiledSchema,
  type Descendant,
  type DocumentValue,
  type Editor,
  isElementNode,
  isTextNode,
  type Range,
  type Selection,
  type Step,
  blockAt,
  blockCount,
  nodeGet,
  nodesPath,
  selectionGet,
  valueGet,
} from '../core';
import { chunkedToArray, getDocMainChunks } from '../core/chunk-list';
import { sameValue } from '../core/clone';
import { resolveSelectionRoot } from '../core/selection-root';
import { applyStepsToValue, invertSteps } from '../core/steps';
import { getActiveElement } from '../dom/platform';
import { getContentContainer } from '../dom/reconciler';
import {
  getSelectionForEditable,
  readDOMSelectionRange,
} from '../dom/selection-writes';
import type { EditorDomElement } from '../dom/types';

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
  readonly domSelection: Range | null;
  readonly domText: string;
  readonly durationMs: number;
  readonly editable: boolean;
  readonly modelBacked: boolean;
  readonly modelSelection: Range | null;
  readonly modelText: string;
  readonly ok: boolean;
  readonly openOverlayCount: number;
  readonly violations: readonly PhysicsViolation[];
}

export interface PhysicsContext {
  readonly editable: HTMLElement;
  readonly editor: Editor;
  readonly getDOMSelection: () => Range | null;
  readonly getInputState: () => {
    readonly modelOwnedDOMCoverageSelection?: boolean;
    readonly pendingDOMSelectionImport?: boolean;
  };
  readonly getModelRange: () => Range | null;
  readonly isComposing: () => boolean;
  readonly isVirtualized: boolean;
  readonly root?: string;
}

const DEFAULT_SCROLL_JUMP_THRESHOLD_PX = 160;
const EXPLICIT_SCROLL_WINDOW_MS = 250;
const VIOLATION_RING_CAP = 64;
const STEP_INVERT_SAMPLE_INTERVAL = 4;
const SMALL_DOC_BLOCK_CAP = 64;
const PARITY_FULL_SCAN_CAP = 128;

function nowMs(): number {
  return typeof performance !== 'undefined' &&
    typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function selectionKey(selection: Range | null): string {
  if (!selection) return 'null';
  const a = `${selection.anchor.path.join('.')}:${selection.anchor.offset}`;
  const f = `${selection.focus.path.join('.')}:${selection.focus.offset}`;
  return `${a}|${f}`;
}

/** Collects plain selectable text from a node tree, respecting schema void and non-selectable rules. */
export function collectSchemaNodeText(
  node: Descendant | null | undefined,
  schema?: CompiledSchema
): string {
  if (!node) return '';
  if (isTextNode(node)) return node.text;
  if (!isElementNode(node)) return '';
  if (schema) {
    const behavior = schema.getElementBehavior(node);
    if (!behavior.selectable || behavior.void) return '';
  }
  let out = '';
  for (const child of node.children) {
    out += collectSchemaNodeText(child, schema);
  }
  return out;
}

function isRangeSelection(
  selection: Selection | null
): selection is Selection & {
  readonly anchor: Range['anchor'];
  readonly focus: Range['focus'];
  readonly kind: 'text';
} {
  return Boolean(selection && selection.kind === 'text');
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

  const domSel = getSelectionForEditable(editable);
  if (
    !domSel ||
    domSel.rangeCount === 0 ||
    !domSel.isCollapsed ||
    !domSel.anchorNode ||
    !editable.contains(domSel.anchorNode)
  ) {
    return null;
  }

  const range = readDOMSelectionRange(domSel, 0);
  if (!range) return null;
  let rect = range.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) {
    const clientRects = range.getClientRects();
    if (clientRects.length > 0 && clientRects[0]) {
      rect = clientRects[0];
    } else {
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
  out: EditorDomElement[]
): void {
  for (
    let child = container.firstElementChild;
    child;
    child = child.nextElementSibling
  ) {
    if (child !== editable && child.getAttribute('data-editor') === 'true') {
      continue;
    }
    if (child.getAttribute('data-editor-node') === 'element') {
      out.push(child as EditorDomElement);
    } else {
      collectTopLevelBlockElements(child, editable, out);
    }
  }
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
  const { schema } = editor.state;
  const totalModelBlocks = blockCount(editor, root);
  const container = getContentContainer(editable);

  const resolveIndex = (el: EditorDomElement, domPos: number): number => {
    if (typeof el.__edBlockIdx === 'number') return el.__edBlockIdx;
    if (ctx.isVirtualized) {
      const nodeKey = el.getAttribute('data-editor-node-key');
      const path = nodeKey ? nodesPath(editor, nodeKey, root) : null;
      if (path && path.length === 1 && typeof path[0] === 'number') {
        return path[0];
      }
    }
    return domPos;
  };

  // O(1) direct-child fast path on large non-virtualized documents (>128 blocks)
  // avoids scanning thousands of DOM siblings while still checking exact count parity.
  const directCount = container.childElementCount;
  const isDirectBlockContainer =
    !ctx.isVirtualized &&
    directCount > PARITY_FULL_SCAN_CAP &&
    container.firstElementChild?.getAttribute('data-editor-node') ===
      'element' &&
    container.lastElementChild?.getAttribute('data-editor-node') === 'element';

  let domBlockCount: number;
  let inspected: Array<{
    readonly el: EditorDomElement;
    readonly index: number;
  }>;

  if (isDirectBlockContainer) {
    domBlockCount = directCount;
    const samplePositions = new Set<number>([0, directCount - 1]);
    if (
      focusBlockIndex !== null &&
      focusBlockIndex >= 0 &&
      focusBlockIndex < directCount
    ) {
      samplePositions.add(focusBlockIndex);
    }
    for (const idx of touchedBlockIndices) {
      if (idx >= 0 && idx < directCount) {
        samplePositions.add(idx);
      }
    }
    inspected = [];
    for (const pos of samplePositions) {
      const el = container.children[pos] as EditorDomElement | undefined;
      if (el?.getAttribute('data-editor-node') === 'element') {
        inspected.push({ el, index: resolveIndex(el, pos) });
      }
    }
  } else {
    const elements: EditorDomElement[] = [];
    collectTopLevelBlockElements(container, editable, elements);
    domBlockCount = elements.length;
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
        if (idx >= 0 && idx < domBlockCount) {
          samplePositions.add(idx);
        }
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
  }

  const domBlocks = inspected.map(({ el, index }) => {
    const modelNode = blockAt(editor, index, root);
    return {
      index,
      model: collectSchemaNodeText(modelNode, schema),
      text: collectBlockDomText(el, editable),
    };
  });

  const modelText =
    domBlocks.length > 0
      ? domBlocks.map((b) => b.model).join('\n')
      : (() => {
          const parts: string[] = [];
          const cap = Math.min(totalModelBlocks, PARITY_FULL_SCAN_CAP);
          for (let i = 0; i < cap; i += 1) {
            parts.push(collectSchemaNodeText(blockAt(editor, i, root), schema));
          }
          return parts.join('\n');
        })();

  const domText =
    domBlocks.length > 0
      ? domBlocks.map((b) => b.text).join('\n')
      : (editable.textContent ?? '').replaceAll('\uFEFF', '');

  return { domBlockCount, domBlocks, domText, modelText, totalModelBlocks };
}

function docValuesEqual(a: DocumentValue, b: DocumentValue): boolean {
  const chunksA = getDocMainChunks(a);
  const chunksB = getDocMainChunks(b);
  if (chunksA.length !== chunksB.length) return false;
  if (!sameValue(chunkedToArray(chunksA), chunkedToArray(chunksB))) {
    return false;
  }
  if (!sameValue(a.roots, b.roots)) return false;
  if (!sameValue(a.records, b.records)) return false;
  return sameValue(a.meta, b.meta);
}

function checkStepInvertibilityOnCommit(
  commit: Commit,
  strict: boolean
): PhysicsViolation | null {
  if (!commit.docChanged || commit.steps.length === 0) return null;
  const docSteps: Step[] = [];
  for (const step of commit.steps) {
    if (step.kind !== 'setSelection') {
      docSteps.push(step);
    }
  }
  if (docSteps.length === 0) return null;

  let inverse: Step[];
  try {
    inverse = invertSteps(docSteps);
  } catch (error) {
    return {
      check: 'step-invertibility',
      detail: `invertSteps threw on commit v${commit.version}: ${error instanceof Error ? error.message : String(error)}`,
      reason: 'invert-throw',
      signature: `step-invertibility:throw:${docSteps[0]?.kind ?? 'unknown'}`,
    };
  }

  // O(1) chunked length check avoids flattening huge documents on hot commits.
  if (!strict && getDocMainChunks(commit.after).length > SMALL_DOC_BLOCK_CAP) {
    return null;
  }

  let reverted: DocumentValue;
  try {
    reverted = applyStepsToValue(commit.after, inverse);
  } catch (error) {
    return {
      check: 'step-invertibility',
      detail: `applyStepsToValue(after, invertSteps(steps)) threw on commit v${commit.version}: ${error instanceof Error ? error.message : String(error)}`,
      reason: 'apply-inverse-throw',
      signature: `step-invertibility:apply-throw:${docSteps[0]?.kind ?? 'unknown'}`,
    };
  }

  if (!docValuesEqual(reverted, commit.before)) {
    return {
      check: 'step-invertibility',
      detail: `Step inverse failed to restore pre-commit document on commit v${commit.version} (${docSteps.map((s) => s.kind).join(',')})`,
      reason: 'roundtrip-mismatch',
      signature: `step-invertibility:mismatch:${docSteps
        .map((s) => s.kind)
        .slice(0, 3)
        .join('+')}`,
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
  readonly onCommit: (commit: Commit) => readonly PhysicsViolation[];
  readonly recordBaselineScroll: () => void;
}

/** Creates a synchronous in-engine physics monitor bound to a mounted editor handle. */
export function createPhysicsMonitor(
  ctx: PhysicsContext,
  onViolation?: (violation: PhysicsViolation) => void
): PhysicsMonitor {
  const violationsRing: PhysicsViolation[] = [];
  const touchedBlockIndices = new Set<number>();
  let commitCounter = 0;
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
    const schema = ctx.editor.state.schema as {
      readonly assertDocument?: (doc: unknown) => void;
      readonly assertFragment?: (nodes: readonly Descendant[]) => void;
    };
    const total = blockCount(ctx.editor, ctx.root);
    try {
      if (total <= SMALL_DOC_BLOCK_CAP) {
        if (typeof schema?.assertDocument !== 'function') return null;
        schema.assertDocument(valueGet(ctx.editor));
      } else if (typeof schema?.assertFragment === 'function') {
        const sample: Descendant[] = [];
        for (const idx of touchedBlockIndices) {
          const blk = blockAt(ctx.editor, idx, ctx.root);
          if (blk) sample.push(blk);
        }
        if (sample.length === 0) {
          const first = blockAt(ctx.editor, 0, ctx.root);
          if (first) sample.push(first);
        }
        if (sample.length > 0) schema.assertFragment(sample);
      }
      return null;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return {
        check: 'schema-closure',
        detail: `Model schema invalid: ${msg}`,
        reason: 'schema-invalid',
        signature: `schema-closure:${msg.slice(0, 60)}`,
      };
    }
  };

  const checkSelectionLegalityAndRoundtrip = (
    activeElementInsideEditor: boolean,
    modelBacked: boolean,
    modelRange: Range | null,
    domRange: Range | null
  ): PhysicsViolation | null => {
    const rawSel = selectionGet(ctx.editor);
    if (isRangeSelection(rawSel)) {
      const rawSelRoot = resolveSelectionRoot(rawSel);
      const selRoot = rawSelRoot === 'main' ? undefined : rawSelRoot;
      const viewRoot = ctx.root === 'main' ? undefined : ctx.root;
      if (selRoot === viewRoot) {
        for (const pt of [rawSel.anchor, rawSel.focus]) {
          const leaf = nodeGet(ctx.editor, pt.path, ctx.root);
          if (
            !leaf ||
            !isTextNode(leaf) ||
            !Number.isInteger(pt.offset) ||
            pt.offset < 0 ||
            pt.offset > leaf.text.length
          ) {
            return {
              check: 'selection-legality-roundtrip',
              detail: `Illegal model selection ${selectionKey(modelRange)} outside document leaves`,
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
      const modelKey = selectionKey(modelRange);
      const domKey = selectionKey(domRange);
      if (modelKey !== domKey) {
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

  const onCommit = (commit: Commit): readonly PhysicsViolation[] => {
    commitCounter += 1;
    const found: PhysicsViolation[] = [];

    if (commit.docChanged && commit.steps.length > 0) {
      if (touchedBlockIndices.size > 32) touchedBlockIndices.clear();
      for (const step of commit.steps) {
        const path =
          'path' in step && Array.isArray(step.path)
            ? step.path
            : 'from' in step && Array.isArray(step.from)
              ? step.from
              : null;
        if (path && typeof path[0] === 'number') {
          touchedBlockIndices.add(path[0]);
        }
      }

      const shouldSample =
        commitCounter % STEP_INVERT_SAMPLE_INTERVAL === 0 ||
        commit.steps.length <= 4;
      if (shouldSample) {
        const invertViolation = checkStepInvertibilityOnCommit(commit, false);
        if (invertViolation) {
          lastStepInvertViolation = invertViolation;
          found.push(invertViolation);
          pushViolation(invertViolation);
        }
      }
    }

    const doc = ctx.editable.ownerDocument;
    const { active, inside } = isActiveInside(doc);
    if (
      hadFocusInsideEditor &&
      commit.docChanged &&
      ctx.editable.isContentEditable &&
      !inside &&
      commit.meta?.origin !== 'remote' &&
      commit.meta?.origin !== 'value:replace' &&
      (lastOutsidePointerAt === null || nowMs() - lastOutsidePointerAt > 150) &&
      active === doc.body
    ) {
      lastFocusViolation = {
        check: 'focus-continuity',
        detail: `Focus dropped to body during local commit v${commit.version}`,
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
    const modelBacked =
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
      if (options.strictStepInvertibility) {
        const lastCommit = ctx.editor.lastCommit();
        if (lastCommit) {
          const strictV = checkStepInvertibilityOnCommit(lastCommit, true);
          if (strictV) {
            lastStepInvertViolation = strictV;
          }
        }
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
