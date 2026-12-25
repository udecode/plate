import type React from 'react';
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import {
  childrenGet,
  type Commit,
  type Descendant,
  type Editor,
  focusEditor,
  getEditableElement,
  getEditorRootElement,
  isEditorComposing,
  isElementNode,
  isTextNode,
  mapPoint,
  type Path,
  pathEquals,
  pathPrevious,
  type Point,
  pointsEnd,
  type Range,
  rangeIsCollapsed,
  selectionSet,
  type Step,
  type TextNode,
  textInsert,
  type Transaction,
  marksGet,
  nodeGet,
  nodeKey,
  resolveDOMPoint,
  selectionGet,
  selectionIsCollapsed,
  settleInput,
  textDelete,
} from '../../../core';
import { comparePoints } from '../../../core/clone';
import { hasInputRuleVeto } from '../../../core/input-rules';
import { normalizeRoot } from '../../../core/step-validate';
import { useEditor } from '../../../react/controller';

/** The open query an autocomplete popup offers options for. */
export type ComboboxMatch = Readonly<{
  /** True while an IME composes; `query` then previews the visible preedit. */
  composing: boolean;
  /** Text typed after the trigger. */
  query: string;
  /** Trigger and query; completion replaces this range. */
  range: Range;
  /** The trigger text that opened this popup. */
  trigger: string;
}>;

/** Synchronous completion callback run inside the combobox transaction. Return false to refuse. */
export type ComboboxCompletion = (tx: Transaction) => boolean | void;

/** Visibility and active option reported by a combobox popup to the Editable ARIA writer. */
export type ComboboxPopupState = Readonly<{
  /** The listbox's active option id, mirrored as `aria-activedescendant`. */
  activeOptionId?: string | null;
  /** Optional typed value for the active option so callers never scrape DOM attributes. */
  activeValue?: string | null;
  /** Whether the popup is loading options (`aria-busy`). */
  busy?: boolean;
  /** Whether the popup currently renders at least one selectable option. */
  hasOptions?: boolean;
  /**
   * Whether the popup is showing. Keys, `aria-controls` and
   * `aria-activedescendant` attach only while it shows, and `aria-expanded`
   * follows it. Defaults to true.
   */
  open?: boolean;
}>;

/** Snapshot of the currently active combobox popup for an editor, if any. */
export type ActiveComboboxState = Readonly<{
  activeOptionId: string | null;
  activeValue: string | null;
  busy: boolean;
  hasOptions: boolean;
  listboxId: string;
  match: ComboboxMatch;
  open: boolean;
  trigger: string;
}>;

/** Options for `openComboboxTrigger`. */
export type OpenComboboxTriggerOptions = Readonly<{
  /**
   * Insert a leading space when the caret follows non-whitespace text or an
   * inline element. Defaults to `true`.
   */
  leadingSpace?: boolean;
}>;

/** Options for `useCombobox`. */
export type UseComboboxOptions = {
  /** Stable ref to the Editable this popup serves, as passed to an `afterEditable` slot. */
  editableRef: React.RefObject<HTMLDivElement | null>;
  /** Text or trigger variants that open the popup when typed, such as `'@'`, `'/'`, `'[^'`, or `['$', '¥', '￥', '＄']`. */
  trigger: string | readonly string[];
  /**
   * Fallback accessible name for the Editable while `role="combobox"` is
   * active and the app has not set `aria-label` or `aria-labelledby`.
   * Defaults to `'Autocomplete'`.
   */
  label?: string;
  /** The popup closes once the query is longer. Defaults to 75. */
  maxQueryLength?: number;
  /**
   * Handle Enter, Tab, ArrowUp, ArrowDown, ArrowLeft, ArrowRight, Backspace,
   * or Escape while this popup shows. Return true when handled; unhandled
   * Escape dismisses the popup.
   */
  onKeyDown?: (event: React.KeyboardEvent<HTMLDivElement>) => boolean;
  /**
   * Tested against each query character; the first failure closes the popup.
   * `null` allows any character except a line break. Defaults to `null`.
   */
  queryPattern?: RegExp | null;
  /**
   * Tested against the character before the trigger, or `''` at the start
   * of a text. `null` allows any character. Defaults to `/^\s?$/`.
   */
  triggerPreviousCharPattern?: RegExp | null;
  /**
   * Optional app predicate; return `false` to keep a typed trigger as plain
   * text in custom contexts. Defaults to `null`.
   */
  triggerQuery?: ((editor: Editor) => boolean) | null;
};

/** Return value of `useCombobox`. */
export type UseComboboxReturn = {
  /**
   * The text after a typed trigger, or null when none is active. It does not
   * depend on `open`.
   */
  match: ComboboxMatch | null;
  /** Id for the popup's listbox, mirrored as the Editable's `aria-controls`. */
  listboxId: string;
  /**
   * Replace the offered match's trigger and query through one synchronous
   * transaction, as one undo step. Return false from the callback to refuse.
   */
  complete: (match: ComboboxMatch, callback: ComboboxCompletion) => boolean;
  /** Close the popup and keep the typed text. */
  dismiss: () => void;
  /**
   * Report the popup's current visibility and active option id to the Editable
   * ARIA writer. Call from a layout effect.
   */
  syncPopup: (state: ComboboxPopupState) => void;
};

type ComboboxPolicy = Readonly<{
  label: string;
  maxQueryLength: number;
  queryPattern: RegExp | null;
  trigger: string | readonly string[];
  triggerPreviousCharPattern: RegExp | null;
  triggerQuery: ((editor: Editor) => boolean) | null;
  triggers: readonly string[];
}>;
type ComboboxPopup = {
  activeOptionId: string | null;
  activeValue: string | null;
  busy: boolean;
  hasOptions: boolean;
  readonly listboxId: string;
  onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => boolean;
  open: boolean;
  policy: ComboboxPolicy;
};
type TrackedRange = Readonly<{ anchor: Point; focus: Point; root?: string }>;
type Occurrence = {
  readonly popup: ComboboxPopup;
  trigger: TrackedRange | null;
  readonly triggerText: string;
  typedExtent: TrackedRange | null;
};
type TypedInsertion = Readonly<{
  caret: Point;
  insertStart: Point;
  length: number;
  root?: string;
}>;

const DEFAULT_PREVIOUS_CHAR_PATTERN = /^\s?$/;
const DEFAULT_MAX_QUERY_LENGTH = 75;
const POPUP_KEYS = new Set(
  'ArrowDown ArrowLeft ArrowRight ArrowUp Backspace Enter Escape Tab'.split(' ')
);
const TYPED_ORIGINS = new Set([
  'combobox:trigger',
  'input:compositionEnd',
  'input:insertText',
]);
const DEFAULT_VETO_ELEMENT_TYPES = new Set(
  'code-block code-line codeBlock codeLine code_block code_line'.split(' ')
);
const REFUSED = new Error('combobox completion refused');
const NOOP_UNSUB = () => {};
const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

const owners = new WeakMap<Element, ComboboxOwner>();
const ownersByEditor = new WeakMap<Editor, ComboboxOwner>();
const occurrenceOf = new WeakMap<ComboboxMatch, Occurrence>();

const normalizeTriggers = (t: string | readonly string[]): readonly string[] =>
  typeof t === 'string' ? (t ? [t] : []) : t.filter(Boolean);

const sameStringList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((v, i) => v === b[i]);

const stateless = (p: RegExp): RegExp =>
  p.global || p.sticky ? new RegExp(p.source, p.flags.replace(/[gy]/g, '')) : p;

const pointEquals = (a: Point, b: Point): boolean =>
  a.offset === b.offset && pathEquals(a.path, b.path);

const rangeEdges = (
  r: Readonly<{ anchor: Point; focus: Point }>
): [Point, Point] =>
  comparePoints(r.anchor, r.focus) <= 0
    ? [r.anchor, r.focus]
    : [r.focus, r.anchor];

const sameOffer = (a: ComboboxMatch, b: ComboboxMatch) =>
  a.query === b.query && a.trigger === b.trigger;

const sameMatch = (a: ComboboxMatch | null, b: ComboboxMatch) =>
  a !== null &&
  sameOffer(a, b) &&
  a.composing === b.composing &&
  pointEquals(a.range.anchor, b.range.anchor) &&
  pointEquals(a.range.focus, b.range.focus);

function getDeepActiveElement(doc: Document): Element | null {
  let active = doc.activeElement;
  while (active?.shadowRoot?.activeElement) {
    active = active.shadowRoot.activeElement;
  }
  return active;
}

function getShadowRoots(
  node: Node,
  view: (Window & typeof globalThis) | null
): ShadowRoot[] {
  const roots: ShadowRoot[] = [];
  for (let cur: Node | null = view ? node : null; cur;) {
    const root = cur.getRootNode();
    if (!view || !(root instanceof view.ShadowRoot)) break;
    roots.push(root);
    cur = root.host;
  }
  return roots;
}

function mapTrackedRange(
  range: TrackedRange,
  step: Step,
  mode: 'extent' | 'trigger'
): TrackedRange | null {
  const { root } = range;
  const [start, end] = rangeEdges(range);
  if (mode === 'trigger' && step.kind === 'spliceText') {
    if (normalizeRoot(step.root) !== root) return range;
    if (step.removed.length > 0) {
      const samePath = pathEquals(start.path, end.path);
      const hitsStart =
        pathEquals(step.path, start.path) &&
        step.offset + step.removed.length > start.offset &&
        (!samePath || step.offset < end.offset);
      const hitsEnd =
        !samePath &&
        pathEquals(step.path, end.path) &&
        step.offset < end.offset;
      if (hitsStart || hitsEnd) return null;
    }
  }
  const nextStart = mapPoint(start, step, root, 1);
  const nextEnd = mapPoint(end, step, root, mode === 'trigger' ? -1 : 1);
  if (!nextStart || !nextEnd) return null;
  if (mode === 'trigger') {
    return step.kind === 'spliceText' && comparePoints(nextStart, nextEnd) >= 0
      ? null
      : { anchor: nextStart, focus: nextEnd, root };
  }
  return {
    anchor: nextStart,
    focus: comparePoints(nextEnd, nextStart) < 0 ? nextStart : nextEnd,
    root,
  };
}

function isComboboxQuery(query: string, policy: ComboboxPolicy): boolean {
  if (query.length > policy.maxQueryLength || /^\s/.test(query)) return false;
  const pattern = policy.queryPattern ? stateless(policy.queryPattern) : null;
  for (const ch of query) {
    if (ch === '\n' || ch === '\r' || (pattern && !pattern.test(ch))) {
      return false;
    }
  }
  return true;
}

/** Walks text leaves across `[start..end]` under a shared parent; returns false if aborted or non-text. */
function walkSiblingLeafSlices(
  editor: Editor,
  start: Point,
  end: Point,
  root: string | undefined,
  visit: (
    leaf: TextNode,
    index: number,
    from: number,
    to: number
  ) => boolean | void
): boolean {
  const parent = start.path.slice(0, -1);
  if (
    !pathEquals(parent, end.path.slice(0, -1)) ||
    comparePoints(start, end) > 0
  ) {
    return false;
  }
  const first = start.path.at(-1) ?? 0;
  const last = end.path.at(-1) ?? 0;
  for (let i = first; i <= last; i += 1) {
    const node = nodeGet(editor, [...parent, i], root);
    if (!node || !isTextNode(node)) return false;
    const from = i === first ? start.offset : 0;
    const to = i === last ? end.offset : node.text.length;
    if (to < from || from < 0 || to > node.text.length) return false;
    if (visit(node, i, from, to) === false) return false;
  }
  return true;
}

function findTypedTrigger(
  editor: Editor,
  ins: TypedInsertion,
  policy: ComboboxPolicy
): { readonly range: TrackedRange; readonly text: string } | null {
  const { triggers } = policy;
  if (!triggers.length) return null;
  const maxLen = triggers.reduce((m, t) => Math.max(m, t.length), 0);
  const want = ins.length + maxLen + 1;
  const parent = ins.caret.path.slice(0, -1);
  const leaves: Array<{ path: Path; start: number; text: string }> = [];
  let got = 0;
  for (let i = ins.caret.path.at(-1) ?? 0; i >= 0 && got < want; i -= 1) {
    const path = [...parent, i];
    const node = nodeGet(editor, path, ins.root);
    if (!node || !isTextNode(node)) break;
    const end = leaves.length ? node.text.length : ins.caret.offset;
    const start = Math.max(0, end - (want - got));
    leaves.push({ path, start, text: node.text.slice(start, end) });
    got += end - start;
  }
  leaves.reverse();
  const full = leaves.map((l) => l.text).join('');
  const typedFrom = Math.max(0, full.length - ins.length);
  const prevPat = policy.triggerPreviousCharPattern
    ? stateless(policy.triggerPreviousCharPattern)
    : null;

  let best: { end: number; start: number; text: string } | null = null;
  for (const trig of triggers) {
    for (let from = full.length; from >= 0;) {
      const start = full.lastIndexOf(trig, from);
      const end = start + trig.length;
      if (start === -1 || end <= typedFrom) break;
      if (!prevPat || prevPat.test(start > 0 ? full[start - 1] : '')) {
        if (
          !best ||
          start > best.start ||
          (start === best.start && end > best.end)
        ) {
          best = { end, start, text: trig };
        }
        break;
      }
      from = start - 1;
    }
  }
  if (!best) return null;
  const pointAt = (off: number, isEnd: boolean): Point => {
    let rem = off;
    for (const l of leaves) {
      if (
        isEnd ? l.text.length > 0 && rem <= l.text.length : rem < l.text.length
      ) {
        return { offset: l.start + rem, path: l.path };
      }
      rem -= l.text.length;
    }
    return ins.caret;
  };
  return {
    range: {
      anchor: pointAt(best.start, false),
      focus: pointAt(best.end, true),
      root: ins.root,
    },
    text: best.text,
  };
}

function hasComboboxVetoAt(
  editor: Editor,
  start: Point,
  end: Point,
  root?: string
): boolean {
  const parentPath = start.path.slice(0, -1);
  for (let d = 1; d <= parentPath.length; d += 1) {
    const anc = nodeGet(editor, parentPath.slice(0, d), root);
    if (!anc || !isElementNode(anc)) continue;
    if (
      DEFAULT_VETO_ELEMENT_TYPES.has(anc.type) ||
      hasInputRuleVeto(editor, anc.type) ||
      editor.state.schema.getElementBehavior(anc).readOnly ||
      (anc as Record<string, unknown>).locked === true
    ) {
      return true;
    }
  }
  if (
    selectionIsCollapsed(editor) &&
    hasInputRuleVeto(editor, marksGet(editor))
  ) {
    return true;
  }
  if (comparePoints(start, end) < 0) {
    let vetoed = false;
    walkSiblingLeafSlices(editor, start, end, root, (leaf, _i, from, to) => {
      if (to > from && hasInputRuleVeto(editor, leaf)) {
        vetoed = true;
        return false;
      }
      return undefined;
    });
    if (vetoed) return true;
  }
  return false;
}

function readDomTextToCaret(
  editable: HTMLElement,
  editor: Editor,
  fromPoint: Point,
  root?: string
): string | null {
  const doc = editable.ownerDocument;
  const sel = doc.defaultView?.getSelection();
  if (!sel?.rangeCount || !sel.focusNode || !editable.contains(sel.focusNode)) {
    return null;
  }
  const domPt = resolveDOMPoint(editor, fromPoint) as
    | readonly [Node, number]
    | { readonly node: Node; readonly offset: number }
    | null
    | undefined;
  let startNode: Node | null = null;
  let startOffset = 0;
  if (Array.isArray(domPt)) {
    [startNode, startOffset] = [domPt[0] ?? null, domPt[1]];
  } else if (domPt && 'node' in domPt) {
    ({ node: startNode, offset: startOffset } = domPt);
  }

  if (!startNode) {
    const leaf = nodeGet(editor, fromPoint.path, root);
    const key = leaf ? nodeKey(editor, leaf, root) : null;
    if (key != null) {
      const ks = String(key);
      const esc =
        typeof CSS?.escape === 'function'
          ? CSS.escape(ks)
          : ks.replace(/["\\]/g, '\\$&');
      const host = editable.querySelector<HTMLElement>(
        `[data-editor-node="text"][data-editor-node-key="${esc}"]`
      );
      if (host) {
        const walker = doc.createTreeWalker(host, NodeFilter.SHOW_TEXT);
        let rem = fromPoint.offset;
        for (let cur = walker.nextNode(); cur; cur = walker.nextNode()) {
          const raw = cur.textContent ?? '';
          const zws = raw.startsWith('\uFEFF') ? 1 : 0;
          if (rem <= raw.length - zws) {
            startNode = cur;
            startOffset = rem + zws;
            break;
          }
          rem -= raw.length - zws;
        }
      }
    }
  }
  if (!startNode || !editable.contains(startNode)) return null;
  try {
    const range = doc.createRange();
    range.setStart(startNode, startOffset);
    range.setEnd(sel.focusNode, sel.focusOffset);
    return range.collapsed ? '' : range.toString().replace(/\uFEFF/g, '');
  } catch {
    return null;
  }
}

function getLeafAtDoc(
  doc: Commit['before'],
  path: Path,
  root: string | undefined
): TextNode | null {
  let list: readonly Descendant[] | undefined =
    root !== undefined
      ? doc.roots && Object.hasOwn(doc.roots, root)
        ? doc.roots[root]
        : undefined
      : doc.children;
  let cur: Descendant | undefined;
  for (const idx of path) {
    cur = list?.[idx];
    list = cur && isElementNode(cur) ? cur.children : undefined;
  }
  return cur && isTextNode(cur) ? cur : null;
}

const matchesSplice = (
  before: string,
  after: string,
  startOff: number,
  endOff: number,
  focusOff: number
) =>
  startOff >= 0 &&
  focusOff > startOff &&
  after.length ===
    before.length - (endOff - startOff) + (focusOff - startOff) &&
  after.slice(0, startOff) === before.slice(0, startOff) &&
  after.slice(focusOff) === before.slice(endOff);

function extractTypedInsertion(commit: Commit): TypedInsertion | null {
  const origin = commit.meta?.origin;
  const sel = commit.selectionAfter;
  if (
    !origin ||
    !TYPED_ORIGINS.has(origin) ||
    sel?.kind !== 'text' ||
    !pointEquals(sel.anchor, sel.focus)
  ) {
    return null;
  }
  const root = normalizeRoot(sel.root);
  let totalInserted = 0;
  let insertStart: Point | null = null;
  for (const step of commit.steps) {
    if (normalizeRoot((step as { readonly root?: string }).root) !== root) {
      continue;
    }
    if (step.kind === 'spliceText' && step.insert.length > 0) {
      insertStart ??= { offset: step.offset, path: step.path };
      totalInserted += step.insert.length;
    } else if (step.kind === 'spliceChildren' && step.insert.length > 0) {
      step.insert.forEach((child, i) => {
        if (isTextNode(child) && child.text.length > 0) {
          insertStart ??= { offset: 0, path: [...step.path, step.index + i] };
          totalInserted += child.text.length;
        }
      });
    }
  }
  if ((!totalInserted || !insertStart) && !commit.steps.length) {
    const { focus } = sel;
    const afterLeaf = getLeafAtDoc(commit.after, focus.path, root);
    const beforeLeaf = getLeafAtDoc(commit.before, focus.path, root);
    const sb = commit.selectionBefore;
    if (afterLeaf && !beforeLeaf && focus.offset > 0) {
      insertStart = { offset: 0, path: focus.path };
      totalInserted = focus.offset;
    } else if (afterLeaf && beforeLeaf) {
      const sameLeafBefore =
        sb?.kind === 'text' &&
        normalizeRoot(sb.root) === root &&
        pathEquals(sb.anchor.path, focus.path) &&
        pathEquals(sb.focus.path, focus.path);
      const startOff = sameLeafBefore
        ? Math.min(sb.anchor.offset, sb.focus.offset)
        : focus.offset - (afterLeaf.text.length - beforeLeaf.text.length);
      const endOff = sameLeafBefore
        ? Math.max(sb.anchor.offset, sb.focus.offset)
        : startOff;
      if (
        matchesSplice(
          beforeLeaf.text,
          afterLeaf.text,
          startOff,
          endOff,
          focus.offset
        )
      ) {
        insertStart = { offset: startOff, path: focus.path };
        totalInserted = focus.offset - startOff;
      }
    }
  }
  return totalInserted > 0 && insertStart
    ? { caret: sel.focus, insertStart, length: totalInserted, root }
    : null;
}

class ComboboxOwner {
  private readonly aria = new Map<
    string,
    { orig: string | null; val: string | null }
  >();
  private readonly popupListeners = new Map<ComboboxPopup, Set<() => void>>();
  private activePublishedPopup: ComboboxPopup | null = null;
  private completing = false;
  private composing = false;
  private lastSeenChildren: readonly Descendant[] | null = null;
  private match: ComboboxMatch | null = null;
  private occurrence: Occurrence | null = null;
  private readonly popups: ComboboxPopup[] = [];
  private preeditData = '';
  private stop: (() => void) | null = null;
  readonly element: HTMLElement;
  readonly view: Editor;

  constructor(view: Editor, element: HTMLElement) {
    this.element = element;
    this.view = view;
  }

  complete(
    popup: ComboboxPopup,
    expected: ComboboxMatch,
    callback: ComboboxCompletion
  ): boolean {
    const { match, occurrence } = this;
    if (
      occurrence?.popup !== popup ||
      occurrenceOf.get(expected) !== occurrence ||
      !match ||
      !sameOffer(match, expected) ||
      this.composing
    ) {
      return false;
    }
    settleInput(this.view);
    this.completing = true;
    try {
      this.view.tx(
        (tx) => {
          const active = this.resolveActiveQuery(occurrence, false);
          if (!active || active.query !== expected.query) throw REFUSED;
          const { caret, caretRoot, triggerStart } = active;
          const rootOpt = caretRoot ? { root: caretRoot } : {};
          if (comparePoints(triggerStart, caret) < 0) {
            textDelete(tx, {
              at: { anchor: triggerStart, focus: caret },
              ...rootOpt,
            });
          }
          tx.setSelection({
            anchor: triggerStart,
            focus: triggerStart,
            kind: 'text',
            ...rootOpt,
          });
          const result: unknown = callback(tx);
          if (result === false) throw REFUSED;
          if (
            typeof (result as PromiseLike<unknown> | null)?.then === 'function'
          ) {
            throw new TypeError('A combobox completion must be synchronous.');
          }
        },
        { merge: false, origin: 'combobox:complete' }
      );
    } catch (error) {
      if (error === REFUSED) return false;
      throw error;
    } finally {
      this.completing = false;
    }
    this.close();
    return true;
  }

  dismiss(popup: ComboboxPopup): void {
    if (this.occurrence?.popup === popup) this.close();
  }

  getActiveState(): ActiveComboboxState | null {
    if (this.completing) return null;
    const popup = this.match ? this.occurrence?.popup : undefined;
    if (popup && this.match) {
      return {
        activeOptionId: popup.open ? popup.activeOptionId : null,
        activeValue: popup.open ? popup.activeValue : null,
        busy: popup.busy,
        hasOptions: popup.hasOptions,
        listboxId: popup.listboxId,
        match: this.match,
        open: popup.open,
        trigger: this.match.trigger,
      };
    }
    if (
      this.popups.length > 0 &&
      this.lastSeenChildren !== childrenGet(this.view)
    ) {
      return this.peekPendingTriggerState();
    }
    return null;
  }

  private peekPendingTriggerState(): ActiveComboboxState | null {
    const sel = selectionGet(this.view);
    if (!sel || sel.kind !== 'text' || !pointEquals(sel.anchor, sel.focus)) {
      return null;
    }
    if (!this.isEditable()) return null;
    const caret = sel.focus;
    const root = normalizeRoot(sel.root);
    const leaf = nodeGet(this.view, caret.path, root);
    if (!leaf || !isTextNode(leaf) || caret.offset === 0) return null;
    const before = leaf.text.slice(0, caret.offset);

    for (const popup of this.popups) {
      const { policy } = popup;
      if (policy.triggerQuery && !policy.triggerQuery(this.view)) continue;
      const prevPat = policy.triggerPreviousCharPattern
        ? stateless(policy.triggerPreviousCharPattern)
        : null;
      for (const trig of policy.triggers) {
        const idx = before.lastIndexOf(trig);
        if (idx === -1) continue;
        const prevChar = idx > 0 ? (before[idx - 1] ?? '') : '';
        if (prevPat && !prevPat.test(prevChar)) continue;
        const query = before.slice(idx + trig.length);
        if (!isComboboxQuery(query, policy)) continue;
        const triggerStart: Point = { offset: idx, path: caret.path };
        if (hasComboboxVetoAt(this.view, triggerStart, caret, root)) continue;
        return {
          activeOptionId: null,
          activeValue: null,
          busy: popup.busy,
          hasOptions: popup.hasOptions,
          listboxId: popup.listboxId,
          match: {
            composing: this.composing,
            query,
            range: { anchor: triggerStart, focus: caret },
            trigger: trig,
          },
          open: popup.open,
          trigger: trig,
        };
      }
    }
    return null;
  }

  getMatch = (popup: ComboboxPopup): ComboboxMatch | null =>
    this.occurrence?.popup === popup ? this.match : null;

  mount(popup: ComboboxPopup): () => void {
    this.popups.push(popup);
    if (this.popups.length === 1) this.start();
    return () => {
      const idx = this.popups.indexOf(popup);
      if (idx !== -1) this.popups.splice(idx, 1);
      if (this.occurrence?.popup === popup) this.close();
      if (this.popups.length > 0) return;
      this.stop?.();
      this.stop = null;
      if (owners.get(this.element) === this) owners.delete(this.element);
      if (ownersByEditor.get(this.view) === this) {
        ownersByEditor.delete(this.view);
      }
    };
  }

  openTrigger(trigger: string, options?: OpenComboboxTriggerOptions): boolean {
    if (
      !trigger ||
      !this.isEditable() ||
      this.composing ||
      isEditorComposing(this.view)
    ) {
      return false;
    }

    focusEditor(this.view);
    const active = this.activeElement();
    if (
      !active ||
      (active !== this.element && !this.element.contains(active))
    ) {
      this.element.focus();
    }
    const focused = this.activeElement();
    if (
      !focused ||
      (focused !== this.element && !this.element.contains(focused))
    ) {
      return false;
    }

    const selection = selectionGet(this.view);
    const root =
      selection?.kind === 'text' ? normalizeRoot(selection.root) : undefined;
    const [anchorPoint, endPoint] =
      selection?.kind === 'text'
        ? rangeEdges(selection)
        : (() => {
            const end = pointsEnd(this.view, []);
            return [end, end] as const;
          })();

    if (!anchorPoint || !endPoint) return false;
    if (hasComboboxVetoAt(this.view, anchorPoint, endPoint, root)) {
      return false;
    }

    const addLeadingSpace = options?.leadingSpace !== false;
    let prevChar = '';
    const leaf = nodeGet(this.view, anchorPoint.path, root);
    if (leaf && isTextNode(leaf) && anchorPoint.offset > 0) {
      prevChar = leaf.text[anchorPoint.offset - 1] ?? '';
    } else if (anchorPoint.offset === 0 && (anchorPoint.path.at(-1) ?? 0) > 0) {
      const prev = nodeGet(this.view, pathPrevious(anchorPoint.path), root);
      if (prev && isElementNode(prev)) {
        prevChar = '\uFFFC';
      } else if (prev && isTextNode(prev) && prev.text.length > 0) {
        prevChar = prev.text.at(-1) ?? '';
      }
    }

    const needsLeadingSpace =
      addLeadingSpace && prevChar !== '' && !/\s/.test(prevChar);
    const effectivePrevChar = needsLeadingSpace ? ' ' : prevChar;

    const canMatch = this.popups.some((popup) => {
      const { policy } = popup;
      const matched = policy.triggers.some(
        (t) =>
          trigger === t ||
          (trigger.startsWith(t) &&
            isComboboxQuery(trigger.slice(t.length), policy))
      );
      if (!matched) return false;
      const prevPat = policy.triggerPreviousCharPattern
        ? stateless(policy.triggerPreviousCharPattern)
        : null;
      if (prevPat && !prevPat.test(effectivePrevChar)) return false;
      if (policy.triggerQuery && !policy.triggerQuery(this.view)) return false;
      return true;
    });

    if (!canMatch) return false;

    this.view.tx(
      (tx) => {
        const curSel = tx.selection();
        if (!curSel || curSel.kind !== 'text') {
          const end = pointsEnd(tx, []);
          if (!end) return;
          selectionSet(tx, { anchor: end, focus: end });
        } else if (!rangeIsCollapsed(curSel)) {
          textDelete(tx, { at: curSel });
        }
        textInsert(tx, needsLeadingSpace ? ` ${trigger}` : trigger);
      },
      { merge: false, origin: 'combobox:trigger' }
    );

    focusEditor(this.view);
    return Boolean(this.getActiveState());
  }

  subscribe(popup: ComboboxPopup, listener: () => void): () => void {
    let bucket = this.popupListeners.get(popup);
    if (!bucket) this.popupListeners.set(popup, (bucket = new Set()));
    bucket.add(listener);
    return () => {
      bucket.delete(listener);
      if (!bucket.size) this.popupListeners.delete(popup);
    };
  }

  syncAria(): void {
    const popup = this.match ? this.occurrence?.popup : undefined;
    if (!popup && !this.aria.size) return;
    const el = this.element;
    const curLabel = el.getAttribute('aria-label');
    const savedLabel = this.aria.get('aria-label');
    const hasAppLabel =
      el.hasAttribute('aria-labelledby') ||
      (curLabel !== null && !(savedLabel && curLabel === savedLabel.val));
    const next: Record<string, string | null> = popup
      ? {
          'aria-autocomplete': 'list',
          'aria-expanded': String(popup.open),
          'aria-haspopup': 'listbox',
          'aria-multiline': null,
          role: 'combobox',
          ...(!hasAppLabel && {
            'aria-label': popup.policy.label || 'Autocomplete',
          }),
          ...(popup.open && {
            'aria-controls': popup.listboxId,
            ...(popup.activeOptionId && {
              'aria-activedescendant': popup.activeOptionId,
            }),
          }),
        }
      : {};

    for (const [name, rec] of this.aria) {
      if (name in next) continue;
      if (
        el.getAttribute(name) === rec.val ||
        (!popup?.open &&
          (name === 'aria-controls' || name === 'aria-activedescendant'))
      ) {
        this.writeAttr(name, rec.orig);
      }
      this.aria.delete(name);
    }
    if (!popup?.open) {
      const ctrl = el.getAttribute('aria-controls');
      if (ctrl !== null && this.popups.some((p) => p.listboxId === ctrl)) {
        el.removeAttribute('aria-controls');
        el.removeAttribute('aria-activedescendant');
      }
    }
    for (const [name, val] of Object.entries(next)) {
      const cur = el.getAttribute(name);
      const rec = this.aria.get(name);
      this.aria.set(name, {
        orig: !rec || cur !== rec.val ? cur : rec.orig,
        val,
      });
      this.writeAttr(name, val);
    }
  }

  refresh(): void {
    const next = this.read();
    if (!next) {
      this.close();
      return;
    }
    if (sameMatch(this.match, next)) return;
    this.match = next;
    this.publish();
  }

  private close(): void {
    if (!this.occurrence && !this.match) return;
    this.occurrence = null;
    this.match = null;
    this.publish();
  }

  private readonly activeElement = () =>
    getDeepActiveElement(this.element.ownerDocument);

  private readonly isEditable = () =>
    this.element.isConnected &&
    !this.view.state.readOnly &&
    this.element.getAttribute('contenteditable') !== 'false';

  private writeAttr(name: string, value: string | null): void {
    if (value === null) this.element.removeAttribute(name);
    else if (this.element.getAttribute(name) !== value) {
      this.element.setAttribute(name, value);
    }
  }

  private resolveActiveQuery(occ: Occurrence, checkOtherFocus: boolean) {
    const { popup, trigger, triggerText, typedExtent } = occ;
    const sel = selectionGet(this.view);
    const active = checkOtherFocus ? this.activeElement() : null;
    if (
      !trigger ||
      !typedExtent ||
      sel?.kind !== 'text' ||
      !pointEquals(sel.anchor, sel.focus) ||
      !this.isEditable() ||
      (checkOtherFocus &&
        Boolean(active?.closest('[data-editor="true"]')) &&
        !this.element.contains(active))
    ) {
      return null;
    }
    const caret = sel.focus;
    const caretRoot = normalizeRoot(sel.root);
    const [triggerStart, triggerEnd] = rangeEdges(trigger);
    const [, typedEnd] = rangeEdges(typedExtent);
    if (hasComboboxVetoAt(this.view, triggerStart, caret, caretRoot)) {
      return null;
    }
    const { policy } = popup;
    let query: string | null = null;
    if (
      policy.triggers.includes(triggerText) &&
      trigger.root === caretRoot &&
      comparePoints(caret, triggerEnd) >= 0 &&
      comparePoints(caret, typedEnd) <= 0
    ) {
      const endLeaf = triggerEnd.path.at(-1) ?? 0;
      const maxTotal = triggerText.length + policy.maxQueryLength;
      let total = 0;
      let trigLen = 0;
      const parts: string[] = [];
      const ok = walkSiblingLeafSlices(
        this.view,
        triggerStart,
        caret,
        caretRoot,
        (leaf, i, from, to) => {
          total += to - from;
          if (total > maxTotal) return false;
          if (i < endLeaf) trigLen += to - from;
          else if (i === endLeaf) trigLen += triggerEnd.offset - from;
          parts.push(leaf.text.slice(from, to));
          return undefined;
        }
      );
      if (ok) {
        const run = parts.join('');
        const q = run.slice(trigLen);
        if (
          run.slice(0, trigLen) === triggerText &&
          isComboboxQuery(q, policy)
        ) {
          query = q;
        }
      }
    }
    return { caret, caretRoot, query, triggerEnd, triggerStart };
  }

  private onTyped(insertion: TypedInsertion): void {
    const active = this.activeElement();
    if (
      !active ||
      (active !== this.element && !this.element.contains(active)) ||
      !this.isEditable() ||
      hasComboboxVetoAt(
        this.view,
        insertion.insertStart,
        insertion.caret,
        insertion.root
      )
    ) {
      return;
    }

    let latest: {
      popup: ComboboxPopup;
      range: TrackedRange;
      text: string;
    } | null = null;
    for (const popup of this.popups) {
      const hit = findTypedTrigger(this.view, insertion, popup.policy);
      if (!hit) continue;
      const [triggerStart] = rangeEdges(hit.range);
      if (
        (!latest ||
          comparePoints(triggerStart, rangeEdges(latest.range)[0]) > 0) &&
        !hasComboboxVetoAt(
          this.view,
          triggerStart,
          insertion.caret,
          insertion.root
        ) &&
        (!popup.policy.triggerQuery || popup.policy.triggerQuery(this.view))
      ) {
        latest = { popup, ...hit };
      }
    }

    if (latest) {
      const [triggerStart] = rangeEdges(latest.range);
      this.occurrence = {
        popup: latest.popup,
        trigger: latest.range,
        triggerText: latest.text,
        typedExtent: {
          anchor: triggerStart,
          focus: insertion.caret,
          root: insertion.root,
        },
      };
      this.match = null;
      return;
    }

    const occ = this.occurrence;
    if (occ?.trigger && occ.typedExtent) {
      const [triggerStart] = rangeEdges(occ.trigger);
      const [, typedEnd] = rangeEdges(occ.typedExtent);
      if (
        occ.typedExtent.root === insertion.root &&
        comparePoints(insertion.caret, typedEnd) > 0 &&
        walkSiblingLeafSlices(
          this.view,
          typedEnd,
          insertion.insertStart,
          insertion.root,
          (_leaf, _i, from, to) => to <= from
        )
      ) {
        occ.typedExtent = {
          anchor: triggerStart,
          focus: insertion.caret,
          root: insertion.root,
        };
      }
    }
  }

  private onCommit(commit: Commit): void {
    this.lastSeenChildren = childrenGet(this.view);
    if (commit.meta?.origin === 'input:compositionEnd') {
      this.composing = false;
      this.preeditData = '';
    }
    const { occurrence } = this;
    if (occurrence && commit.steps.length) {
      for (const step of commit.steps) {
        if (occurrence.trigger) {
          occurrence.trigger = mapTrackedRange(
            occurrence.trigger,
            step,
            'trigger'
          );
        }
        if (occurrence.typedExtent) {
          occurrence.typedExtent = mapTrackedRange(
            occurrence.typedExtent,
            step,
            'extent'
          );
        }
      }
    }
    const insertion = extractTypedInsertion(commit);
    if (insertion) this.onTyped(insertion);
    this.refresh();
  }

  private onKeyDown(event: KeyboardEvent): boolean {
    const popup = this.match ? this.occurrence?.popup : undefined;
    if (
      !popup?.open ||
      !POPUP_KEYS.has(event.key) ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      this.composing ||
      event.isComposing ||
      event.key === 'Process' ||
      (event as { readonly keyCode?: number }).keyCode === 229
    ) {
      return false;
    }
    if (
      popup.onKeyDown(event as unknown as React.KeyboardEvent<HTMLDivElement>)
    ) {
      return true;
    }
    if (event.key !== 'Escape') return false;
    this.close();
    return true;
  }

  private publish(): void {
    this.syncAria();
    const prev = this.activePublishedPopup;
    const next = this.match ? (this.occurrence?.popup ?? null) : null;
    this.activePublishedPopup = next;
    for (const p of prev === next ? [next] : [prev, next]) {
      if (!p) continue;
      for (const fn of this.popupListeners.get(p) ?? []) fn();
    }
  }

  private read(): ComboboxMatch | null {
    const { occurrence } = this;
    const active = occurrence
      ? this.resolveActiveQuery(occurrence, true)
      : null;
    if (!occurrence || !active) return null;
    const { caret, caretRoot, query, triggerEnd, triggerStart } = active;
    let out: ComboboxMatch | null = null;
    if (query === null) {
      out =
        this.composing && this.match
          ? { ...this.match, composing: true }
          : null;
    } else {
      let resolved = query;
      if (this.composing) {
        const { policy } = occurrence.popup;
        const domPreview = readDomTextToCaret(
          this.element,
          this.view,
          triggerEnd,
          caretRoot
        );
        if (
          domPreview !== null &&
          domPreview !== query &&
          isComboboxQuery(domPreview, policy)
        ) {
          resolved = domPreview;
        } else if (this.preeditData) {
          const cand = `${query}${this.preeditData}`;
          if (isComboboxQuery(cand, policy)) resolved = cand;
        }
      }
      out = {
        composing: this.composing,
        query: resolved,
        range: { anchor: triggerStart, focus: caret },
        trigger: occurrence.triggerText,
      };
    }
    if (out) occurrenceOf.set(out, occurrence);
    return out;
  }

  private start(): void {
    this.lastSeenChildren = childrenGet(this.view);
    const unsubscribe = this.view.subscribe((c) => this.onCommit(c));
    const endComp = () => {
      this.composing = false;
      this.preeditData = '';
    };
    const refreshIfOpen = () => {
      if (this.occurrence) this.refresh();
    };
    const { ownerDocument } = this.element;
    const ac = new AbortController();
    const on = (t: EventTarget, type: string, fn: EventListener, cap = false) =>
      t.addEventListener(type, fn, { capture: cap, signal: ac.signal });

    on(this.element, 'compositionstart', () => {
      this.composing = true;
      this.preeditData = '';
      refreshIfOpen();
    });
    on(this.element, 'compositionupdate', (ev) => {
      this.composing = true;
      const { data } = ev as CompositionEvent;
      this.preeditData = typeof data === 'string' ? data : '';
      refreshIfOpen();
    });
    on(this.element, 'input', (ev) => {
      if (this.composing || (ev as InputEvent).isComposing) refreshIfOpen();
    });
    on(this.element, 'compositionend', () => {
      endComp();
      if (this.occurrence) {
        this.refresh();
        queueMicrotask(() => !this.composing && refreshIfOpen());
      }
    });
    on(this.element, 'blur', () => {
      if (this.composing) {
        endComp();
        refreshIfOpen();
      }
    });
    on(
      this.element,
      'keydown',
      (ev) => {
        if (!this.onKeyDown(ev as KeyboardEvent)) return;
        // native-override: combobox popup consumes navigation and selection keys before editor input runs
        ev.preventDefault();
        ev.stopImmediatePropagation();
        ev.stopPropagation();
      },
      true
    );
    const onFocusIn = () => this.refresh();
    for (const target of [
      ownerDocument,
      ...getShadowRoots(this.element, ownerDocument.defaultView),
    ]) {
      on(target, 'focusin', onFocusIn);
    }

    this.stop = () => {
      unsubscribe();
      ac.abort();
      this.close();
    };
  }
}

/**
 * Returns the active combobox popup state for `editor`, or `null` when no
 * combobox trigger match is active.
 */
export function getActiveCombobox(editor: Editor): ActiveComboboxState | null {
  const direct = ownersByEditor.get(editor);
  if (direct) return direct.getActiveState();
  const el = getEditableElement(editor) ?? getEditorRootElement(editor);
  return el ? (owners.get(el)?.getActiveState() ?? null) : null;
}

/**
 * Focuses `editor`, inserts `trigger` at the caret (or document end when
 * unselected), and opens any matching combobox popup synchronously through
 * `ComboboxOwner`. Respects focus, `triggerPreviousCharPattern`, code and
 * readOnly vetoes, `triggerQuery`, and IME composition state.
 * Returns `true` when a combobox popup opened.
 */
export function openComboboxTrigger(
  editor: Editor,
  trigger: string,
  options?: OpenComboboxTriggerOptions
): boolean {
  const direct = ownersByEditor.get(editor);
  if (direct) return direct.openTrigger(trigger, options);
  const el = getEditableElement(editor) ?? getEditorRootElement(editor);
  return el ? (owners.get(el)?.openTrigger(trigger, options) ?? false) : false;
}

/**
 * Autocomplete over ordinary editor text. The popup opens when the user types
 * `trigger` in this Editable and follows the text after it.
 */
export function useCombobox({
  editableRef,
  label = 'Autocomplete',
  maxQueryLength = DEFAULT_MAX_QUERY_LENGTH,
  onKeyDown,
  queryPattern = null,
  trigger,
  triggerPreviousCharPattern = DEFAULT_PREVIOUS_CHAR_PATTERN,
  triggerQuery = null,
}: UseComboboxOptions): UseComboboxReturn {
  const view = useEditor();
  const listboxId = useId();
  const ownerRef = useRef<ComboboxOwner | null>(null);
  const [owner, setOwner] = useState<ComboboxOwner | null>(null);
  const nextPolicy: ComboboxPolicy = {
    label,
    maxQueryLength,
    queryPattern,
    trigger,
    triggerPreviousCharPattern,
    triggerQuery,
    triggers: normalizeTriggers(trigger),
  };
  const popup = useMemo<ComboboxPopup>(
    () => ({
      activeOptionId: null,
      activeValue: null,
      busy: false,
      hasOptions: false,
      listboxId,
      onKeyDown: (ev) => onKeyDown?.(ev) ?? false,
      open: true,
      policy: nextPolicy,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- popup identity stays stable across renders; mutable fields sync in the layout effect below.
    [listboxId]
  );

  useIsomorphicLayoutEffect(() => {
    const el = editableRef.current;
    if (!el) return undefined;
    let next = owners.get(el);
    if (!next) owners.set(el, (next = new ComboboxOwner(view, el)));
    ownersByEditor.set(view, next);
    const unmount = next.mount(popup);
    ownerRef.current = next;
    setOwner(next);
    return () => {
      unmount();
      ownerRef.current = null;
      setOwner(null);
    };
  }, [editableRef, popup, view]);

  useIsomorphicLayoutEffect(() => {
    const prev = popup.policy;
    popup.onKeyDown = (ev) => onKeyDown?.(ev) ?? false;
    popup.policy = nextPolicy;
    if (
      !sameStringList(prev.triggers, nextPolicy.triggers) ||
      prev.queryPattern !== queryPattern ||
      prev.maxQueryLength !== maxQueryLength
    ) {
      ownerRef.current?.refresh();
    }
    ownerRef.current?.syncAria();
  });

  const match = useSyncExternalStore(
    useCallback(
      (listener: () => void) =>
        owner ? owner.subscribe(popup, listener) : NOOP_UNSUB,
      [owner, popup]
    ),
    () => owner?.getMatch(popup) ?? null,
    () => null
  );
  const complete = useCallback(
    (expected: ComboboxMatch, callback: ComboboxCompletion) =>
      owner?.complete(popup, expected, callback) ?? false,
    [owner, popup]
  );
  const dismiss = useCallback(() => owner?.dismiss(popup), [owner, popup]);
  const syncPopup = useCallback(
    (next: ComboboxPopupState) => {
      const open = next.open ?? popup.open;
      const activeOptionId =
        next.activeOptionId === undefined
          ? popup.activeOptionId
          : next.activeOptionId;
      const activeValue =
        next.activeValue === undefined ? popup.activeValue : next.activeValue;
      const busy = next.busy ?? popup.busy;
      const hasOptions = next.hasOptions ?? popup.hasOptions;
      const ariaChanged =
        popup.activeOptionId !== activeOptionId || popup.open !== open;
      popup.open = open;
      popup.activeOptionId = activeOptionId;
      popup.activeValue = activeValue;
      popup.busy = busy;
      popup.hasOptions = hasOptions;
      if (ariaChanged || !open) ownerRef.current?.syncAria();
    },
    [popup]
  );

  return useMemo(
    () => ({ complete, dismiss, listboxId, match, syncPopup }),
    [complete, dismiss, listboxId, match, syncPopup]
  );
}
