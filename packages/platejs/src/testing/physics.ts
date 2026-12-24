import {
  type Commit,
  type Descendant,
  type DocumentValue,
  type Editor,
  isElementNode,
  isTextNode,
  type Path,
  type Range,
  type Selection,
  type Step,
  childrenGet,
  nodeGet,
  selectionGet,
  valueGet,
} from '../core';
import { applyStepsToValue, invertSteps } from '../core/steps';
import {
  getSelectionForEditable,
  readDOMSelectionRange,
} from '../dom/selection-writes';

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
  readonly getPathByNodeKey: (nodeKey: string) => Path | null;
  readonly isComposing: () => boolean;
  readonly root?: string;
}

const DEFAULT_SCROLL_JUMP_THRESHOLD_PX = 160;
const VIOLATION_RING_CAP = 64;
const STEP_INVERT_SAMPLE_INTERVAL = 4;
const STEP_INVERT_MAX_BLOCKS = 64;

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

function collectNodePlainText(node: Descendant | undefined): string {
  if (!node) return '';
  if (isTextNode(node)) return node.text;
  if (isElementNode(node)) {
    let out = '';
    for (const child of node.children) {
      out += collectNodePlainText(child);
    }
    return out;
  }
  return '';
}

function nodesStructurallyEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (
    typeof a !== 'object' ||
    typeof b !== 'object' ||
    a === null ||
    b === null
  ) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i += 1) {
      if (!nodesStructurallyEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const recA = a as Record<string, unknown>;
  const recB = b as Record<string, unknown>;
  const keysA = Object.keys(recA);
  const keysB = Object.keys(recB);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.hasOwn(recB, key)) return false;
    if (!nodesStructurallyEqual(recA[key], recB[key])) return false;
  }
  return true;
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

function readDomBlocks(
  ctx: PhysicsContext,
  children: readonly Descendant[]
): {
  readonly domBlocks: ReadonlyArray<{
    readonly index: number;
    readonly model: string;
    readonly text: string;
  }>;
  readonly domText: string;
  readonly modelText: string;
} {
  const { editable } = ctx;
  const ownRoot = (node: Element) => node.closest('[data-editor="true"]');
  const hostText = (host: Element): string => {
    const copy = host.cloneNode(true) as Element;
    copy
      .querySelectorAll('[data-editor-placeholder]')
      .forEach((node) => node.remove());
    copy
      .querySelectorAll('[data-editor-string][data-editor-length]')
      .forEach((strEl) => {
        const length = Number.parseInt(
          strEl.getAttribute('data-editor-length') ?? '',
          10
        );
        if (Number.isFinite(length)) {
          strEl.textContent = (strEl.textContent ?? '').slice(0, length);
        }
      });
    return (copy.textContent ?? '').replaceAll('\uFEFF', '');
  };

  const keyed = Array.from(
    editable.querySelectorAll(
      '[data-editor-node="element"][data-editor-node-key]'
    )
  ).flatMap((block) => {
    if (ownRoot(block) !== editable) return [];
    const nodeKey = block.getAttribute('data-editor-node-key');
    const path = nodeKey ? ctx.getPathByNodeKey(nodeKey) : null;
    return Array.isArray(path) &&
      path.length === 1 &&
      typeof path[0] === 'number'
      ? [{ block, index: path[0] }]
      : [];
  });
  const blockEntries =
    keyed.length > 0
      ? keyed
      : Array.from(
          editable.querySelectorAll(':scope > [data-editor-node="element"]')
        ).map((block, index) => ({ block, index }));

  const domBlocks = blockEntries.map(({ block, index }) => {
    const text = Array.from(block.querySelectorAll('[data-editor-node="text"]'))
      .filter(
        (host) =>
          ownRoot(host) === editable &&
          host.parentElement?.closest('[data-editor-node="text"]') == null
      )
      .map(hostText)
      .join('');
    return { index, model: collectNodePlainText(children[index]), text };
  });

  const modelText = children
    .map((block) => collectNodePlainText(block))
    .join('\n');
  const domText =
    domBlocks.length > 0
      ? domBlocks.map((b) => b.text).join('\n')
      : (editable.textContent ?? '').replaceAll('\uFEFF', '');

  return { domBlocks, domText, modelText };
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

  if (!strict && commit.after.children.length > STEP_INVERT_MAX_BLOCKS) {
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

  if (!nodesStructurallyEqual(reverted.children, commit.before.children)) {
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
  readonly noteExplicitScroll: () => void;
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
  let commitCounter = 0;
  let lastStepInvertViolation: PhysicsViolation | null = null;
  let lastScrollJumpViolation: PhysicsViolation | null = null;
  let lastFocusViolation: PhysicsViolation | null = null;
  let scrollBaseline = getScrollAnchor(ctx.editable);
  let lastExplicitScrollAt = 0;
  let lastOutsidePointerAt = 0;

  const pushViolation = (violation: PhysicsViolation) => {
    if (violationsRing.length >= VIOLATION_RING_CAP) {
      violationsRing.shift();
    }
    violationsRing.push(violation);
    onViolation?.(violation);
  };

  const checkSchemaClosure = (): PhysicsViolation | null => {
    const schema = ctx.editor.state.schema as {
      readonly assertDocument?: (doc: {
        readonly children: readonly Descendant[];
        readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
      }) => void;
    };
    if (typeof schema?.assertDocument !== 'function') return null;
    try {
      const docVal = valueGet(ctx.editor);
      schema.assertDocument({
        children: docVal.children,
        ...(docVal.roots ? { roots: docVal.roots } : {}),
      });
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
      const selRoot = rawSel.root ?? ctx.root;
      if (selRoot === ctx.root || (selRoot === 'main' && !ctx.root)) {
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
      const shouldSample =
        commitCounter % STEP_INVERT_SAMPLE_INTERVAL === 0 ||
        commit.steps.length <= 4;
      if (shouldSample) {
        lastStepInvertViolation = checkStepInvertibilityOnCommit(commit, false);
        if (lastStepInvertViolation) {
          found.push(lastStepInvertViolation);
          pushViolation(lastStepInvertViolation);
        }
      } else {
        lastStepInvertViolation = null;
      }

      const now = nowMs();
      if (now - lastExplicitScrollAt > 120) {
        const currentScroll = getScrollAnchor(ctx.editable);
        const winDelta = Math.abs(
          currentScroll.winScrollY - scrollBaseline.winScrollY
        );
        const containerDelta = Math.abs(
          currentScroll.scrollTop - scrollBaseline.scrollTop
        );
        const maxDelta = Math.max(winDelta, containerDelta);
        if (maxDelta > DEFAULT_SCROLL_JUMP_THRESHOLD_PX) {
          lastScrollJumpViolation = {
            check: 'scroll-jump',
            detail: `Unexpected scroll jump of ${Math.round(maxDelta)}px during commit v${commit.version}`,
            reason: 'unexpected-scroll-jump',
            signature: `scroll-jump:${Math.round(maxDelta / 50) * 50}`,
          };
          found.push(lastScrollJumpViolation);
          pushViolation(lastScrollJumpViolation);
        } else {
          lastScrollJumpViolation = null;
        }
      } else {
        lastScrollJumpViolation = null;
      }
      scrollBaseline = getScrollAnchor(ctx.editable);
    }

    const doc = ctx.editable.ownerDocument;
    const active = doc.activeElement;
    const insideNow = Boolean(
      active && (active === ctx.editable || ctx.editable.contains(active))
    );
    if (
      commit.docChanged &&
      ctx.editable.isContentEditable &&
      !insideNow &&
      commit.meta?.origin !== 'remote' &&
      commit.meta?.origin !== 'value:replace' &&
      nowMs() - lastOutsidePointerAt > 150 &&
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
    } else if (insideNow) {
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
    const active = doc.activeElement;
    const activeElementInsideEditor = Boolean(
      active && (active === ctx.editable || ctx.editable.contains(active))
    );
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

    const children = childrenGet(ctx.editor, ctx.root);
    const { domBlocks, domText, modelText } = readDomBlocks(ctx, children);
    const modelSelection = ctx.getModelRange();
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
      if (lastStepInvertViolation) {
        violations.push(lastStepInvertViolation);
      }
    }

    if (enabled.has('model-dom-parity')) {
      checked.push('model-dom-parity');
      if (!ctx.isComposing()) {
        if (domBlocks.length > 0) {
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
      if (lastScrollJumpViolation) {
        violations.push(lastScrollJumpViolation);
      } else if (nowMs() - lastExplicitScrollAt > 120) {
        const cur = getScrollAnchor(ctx.editable);
        const maxDelta = Math.max(
          Math.abs(cur.winScrollY - scrollBaseline.winScrollY),
          Math.abs(cur.scrollTop - scrollBaseline.scrollTop)
        );
        if (maxDelta > threshold) {
          violations.push({
            check: 'scroll-jump',
            detail: `Unexpected scroll jump of ${Math.round(maxDelta)}px`,
            reason: 'unexpected-scroll-jump',
            signature: `scroll-jump:${Math.round(maxDelta / 50) * 50}`,
          });
        }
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
    },
    getViolations: () => [...violationsRing],
    noteExplicitScroll: () => {
      lastExplicitScrollAt = nowMs();
      lastScrollJumpViolation = null;
      scrollBaseline = getScrollAnchor(ctx.editable);
    },
    noteOutsidePointerDown: () => {
      lastOutsidePointerAt = nowMs();
    },
    onCommit,
    recordBaselineScroll: () => {
      scrollBaseline = getScrollAnchor(ctx.editable);
    },
  };
}
