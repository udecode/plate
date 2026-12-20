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
  type Commit,
  type Descendant,
  type Editor,
  isElementNode,
  isTextNode,
  mapPoint,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  type Range,
  type Step,
  type TextNode,
  type Transaction,
} from '../../../core';
import { useEditor } from '../../react';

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
  /**
   * Whether the popup is showing. Keys, `aria-controls` and
   * `aria-activedescendant` attach only while it shows, and `aria-expanded`
   * follows it. Defaults to true.
   */
  open?: boolean;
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
}>;

function normalizeTriggers(
  trigger: string | readonly string[]
): readonly string[] {
  if (typeof trigger === 'string') return trigger.length > 0 ? [trigger] : [];
  return trigger.filter((item) => item.length > 0);
}

function sameTriggers(
  a: string | readonly string[],
  b: string | readonly string[]
): boolean {
  if (a === b) return true;
  const listA = normalizeTriggers(a);
  const listB = normalizeTriggers(b);
  if (listA.length !== listB.length) return false;
  for (let i = 0; i < listA.length; i += 1) {
    if (listA[i] !== listB[i]) return false;
  }
  return true;
}

type ComboboxPopup = Readonly<{
  activeOptionId: string | null;
  listboxId: string;
  onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => boolean;
  open: boolean;
  policy: ComboboxPolicy;
}>;

type TrackedRange = Readonly<{
  anchor: Point;
  focus: Point;
  root?: string;
}>;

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
const POPUP_KEYS = new Set([
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'Backspace',
  'Enter',
  'Escape',
  'Tab',
]);
const TYPED_ORIGINS = new Set(['input:compositionEnd', 'input:insertText']);
const DEFAULT_VETO_ELEMENT_TYPES = new Set([
  'code-block',
  'code-line',
  'codeBlock',
  'codeLine',
  'code_block',
  'code_line',
]);
const DEFAULT_VETO_MARKS = new Set(['code']);
const REFUSED = new Error('combobox completion refused');
const SUBSCRIBE_NONE = () => () => {};
const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

const owners = new WeakMap<Element, ComboboxOwner>();
const occurrenceOf = new WeakMap<ComboboxMatch, Occurrence>();

const stateless = (pattern: RegExp): RegExp =>
  pattern.global || pattern.sticky
    ? new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, ''))
    : pattern;

const isThenable = (value: unknown): boolean =>
  typeof (value as PromiseLike<unknown> | null)?.then === 'function';

const normalizeRoot = (root: string | null | undefined): string | undefined =>
  !root || root === 'main' ? undefined : root;

const comparePoints = (a: Point, b: Point): number =>
  pathCompare(a.path, b.path) || a.offset - b.offset;

const pointEquals = (a: Point, b: Point): boolean =>
  a.offset === b.offset && pathEquals(a.path, b.path);

const rangeEdges = (
  range: Readonly<{ anchor: Point; focus: Point }>
): [Point, Point] =>
  comparePoints(range.anchor, range.focus) <= 0
    ? [range.anchor, range.focus]
    : [range.focus, range.anchor];

const sameOffer = (a: ComboboxMatch, b: ComboboxMatch): boolean =>
  a.query === b.query && a.trigger === b.trigger;

const sameMatch = (a: ComboboxMatch | null, b: ComboboxMatch): boolean =>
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
  if (!view) return roots;
  let current: Node | null = node;
  while (current) {
    const root: Node = current.getRootNode();
    if (!(root instanceof view.ShadowRoot)) break;
    roots.push(root);
    current = root.host;
  }
  return roots;
}

function mapTriggerRange(range: TrackedRange, step: Step): TrackedRange | null {
  const { root } = range;
  const [start, end] = rangeEdges(range);

  if (step.kind === 'spliceText') {
    if (normalizeRoot(step.root) !== root) return range;
    if (step.removed.length > 0 && pathEquals(step.path, start.path)) {
      const delStart = step.offset;
      const delEnd = step.offset + step.removed.length;
      if (pathEquals(start.path, end.path)) {
        if (delStart < end.offset && delEnd > start.offset) return null;
      } else if (delEnd > start.offset) {
        return null;
      }
    }
    if (
      step.removed.length > 0 &&
      !pathEquals(start.path, end.path) &&
      pathEquals(step.path, end.path) &&
      step.offset < end.offset
    ) {
      return null;
    }
    const nextStart = mapPoint(start, step, root, 1);
    const nextEnd = mapPoint(end, step, root, -1);
    if (!nextStart || !nextEnd || comparePoints(nextStart, nextEnd) >= 0) {
      return null;
    }
    return { anchor: nextStart, focus: nextEnd, root };
  }

  const nextStart = mapPoint(start, step, root, 1);
  const nextEnd = mapPoint(end, step, root, -1);
  if (!nextStart || !nextEnd) return null;
  return { anchor: nextStart, focus: nextEnd, root };
}

function mapTypedExtentRange(
  range: TrackedRange,
  step: Step
): TrackedRange | null {
  const { root } = range;
  const [start, end] = rangeEdges(range);
  const nextStart = mapPoint(start, step, root, 1);
  const nextEnd = mapPoint(end, step, root, 1);
  if (!nextStart || !nextEnd) return null;
  if (comparePoints(nextEnd, nextStart) < 0) {
    return { anchor: nextStart, focus: nextStart, root };
  }
  return { anchor: nextStart, focus: nextEnd, root };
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

function isAdjacentTextBoundary(
  editor: Editor,
  from: Point,
  to: Point,
  root?: string
): boolean {
  const parentFrom = from.path.slice(0, -1);
  const parentTo = to.path.slice(0, -1);
  if (!pathEquals(parentFrom, parentTo) || comparePoints(from, to) > 0) {
    return false;
  }
  const first = from.path.at(-1) ?? 0;
  const last = to.path.at(-1) ?? 0;
  for (let index = first; index <= last; index += 1) {
    const node = editor.read.node([...parentFrom, index], root);
    if (!node || !isTextNode(node)) return false;
    const start = index === first ? from.offset : 0;
    const end = index === last ? to.offset : node.text.length;
    if (end > start) return false;
  }
  return true;
}

function readTextBeforeCaret(
  editor: Editor,
  caret: Point,
  length: number,
  root?: string
): {
  readonly pointAt: (offset: number, edge: 'end' | 'start') => Point;
  readonly text: string;
} {
  const parent = caret.path.slice(0, -1);
  const leaves: Array<{ path: Path; start: number; text: string }> = [];
  let collected = 0;

  for (
    let index = caret.path.at(-1) ?? 0;
    index >= 0 && collected < length;
    index -= 1
  ) {
    const path = [...parent, index];
    const node = editor.read.node(path, root);
    if (!node || !isTextNode(node)) break;

    const end = leaves.length === 0 ? caret.offset : node.text.length;
    const start = Math.max(0, end - (length - collected));
    leaves.push({ path, start, text: node.text.slice(start, end) });
    collected += end - start;
  }

  leaves.reverse();
  const text = leaves.map((leaf) => leaf.text).join('');

  const pointAt = (offset: number, edge: 'end' | 'start'): Point => {
    let rest = offset;
    for (const leaf of leaves) {
      if (
        edge === 'start'
          ? rest < leaf.text.length
          : leaf.text.length > 0 && rest <= leaf.text.length
      ) {
        return { offset: leaf.start + rest, path: leaf.path };
      }
      rest -= leaf.text.length;
    }
    return caret;
  };

  return { pointAt, text };
}

function findTypedTrigger(
  editor: Editor,
  insertion: TypedInsertion,
  policy: ComboboxPolicy
): TrackedRange | null {
  const triggers = normalizeTriggers(policy.trigger);
  if (triggers.length === 0) return null;

  let maxTriggerLen = 0;
  for (const trig of triggers) {
    if (trig.length > maxTriggerLen) maxTriggerLen = trig.length;
  }

  const run = readTextBeforeCaret(
    editor,
    insertion.caret,
    insertion.length + maxTriggerLen + 1,
    insertion.root
  );
  const typedFrom = Math.max(0, run.text.length - insertion.length);
  const previousPattern = policy.triggerPreviousCharPattern
    ? stateless(policy.triggerPreviousCharPattern)
    : null;

  let bestMatch: { readonly end: number; readonly start: number } | null = null;
  for (const trig of triggers) {
    let searchFrom = run.text.length;
    while (searchFrom >= 0) {
      const start = run.text.lastIndexOf(trig, searchFrom);
      if (start === -1) break;

      const end = start + trig.length;
      if (end <= typedFrom) break;

      const previousChar = start > 0 ? run.text.slice(start - 1, start) : '';
      if (!previousPattern || previousPattern.test(previousChar)) {
        if (
          !bestMatch ||
          start > bestMatch.start ||
          (start === bestMatch.start && end > bestMatch.end)
        ) {
          bestMatch = { end, start };
        }
        break;
      }

      searchFrom = start - 1;
    }
  }

  if (!bestMatch) return null;

  return {
    anchor: run.pointAt(bestMatch.start, 'start'),
    focus: run.pointAt(bestMatch.end, 'end'),
    root: insertion.root,
  };
}

function readTriggerAndQuery(
  editor: Editor,
  start: Point,
  end: Point,
  caret: Point,
  maxTotalLength: number,
  root?: string
): { readonly query: string; readonly trigger: string } | null {
  const parent = caret.path.slice(0, -1);
  const first = start.path.at(-1) ?? 0;
  const endLeaf = end.path.at(-1) ?? 0;
  const last = caret.path.at(-1) ?? 0;
  let total = 0;
  let triggerLen = 0;
  const parts: string[] = [];

  for (let index = first; index <= last; index += 1) {
    const node = editor.read.node([...parent, index], root);
    if (!node || !isTextNode(node)) return null;

    const from = index === first ? start.offset : 0;
    const to = index === last ? caret.offset : node.text.length;
    if (to < from || from < 0 || to > node.text.length) return null;

    const sliceLen = to - from;
    total += sliceLen;
    if (total > maxTotalLength) return null;

    if (index < endLeaf) {
      triggerLen += sliceLen;
    } else if (index === endLeaf) {
      triggerLen += end.offset - from;
    }

    parts.push(node.text.slice(from, to));
  }

  const run = parts.join('');
  return {
    query: run.slice(triggerLen),
    trigger: run.slice(0, triggerLen),
  };
}

function readComboboxQuery(
  editor: Editor,
  {
    caret,
    caretRoot,
    trigger,
    triggerText,
    typedExtentEnd,
  }: Readonly<{
    caret: Point;
    caretRoot?: string;
    trigger: TrackedRange;
    triggerText: string;
    typedExtentEnd: Point;
  }>,
  policy: ComboboxPolicy
): string | null {
  const [start, end] = rangeEdges(trigger);

  const triggers = normalizeTriggers(policy.trigger);
  if (
    !triggers.includes(triggerText) ||
    trigger.root !== caretRoot ||
    !pathEquals(start.path.slice(0, -1), caret.path.slice(0, -1)) ||
    comparePoints(caret, end) < 0 ||
    comparePoints(caret, typedExtentEnd) > 0
  ) {
    return null;
  }

  const run = readTriggerAndQuery(
    editor,
    start,
    end,
    caret,
    triggerText.length + policy.maxQueryLength,
    caretRoot
  );
  if (!run || run.trigger !== triggerText) return null;

  return isComboboxQuery(run.query, policy) ? run.query : null;
}

const vetoElements = new WeakMap<Editor['kit'], Set<string>>();

function getVetoElements(editor: Editor) {
  const cached = vetoElements.get(editor.kit);
  if (cached) return cached;

  const types = new Set(DEFAULT_VETO_ELEMENT_TYPES);
  for (const { handle } of editor.kit.pluginsOrdered) {
    for (const item of editor.plugin(handle).contributions) {
      if (
        !item ||
        typeof item !== 'object' ||
        !('point' in item) ||
        !('value' in item)
      ) {
        continue;
      }
      const { point, value } = item;
      if (
        point &&
        (typeof point === 'function' || typeof point === 'object') &&
        'id' in point &&
        point.id === 'input-rules.veto' &&
        value &&
        typeof value === 'object' &&
        'element' in value &&
        typeof value.element === 'string'
      ) {
        types.add(value.element);
      }
    }
  }
  vetoElements.set(editor.kit, types);
  return types;
}

function hasComboboxVetoAt(
  editor: Editor,
  start: Point,
  end: Point,
  root?: string
): boolean {
  const parentPath = start.path.slice(0, -1);
  for (let depth = 1; depth <= parentPath.length; depth += 1) {
    const anc = editor.read.node(parentPath.slice(0, depth), root);
    if (!anc || !isElementNode(anc)) continue;
    if (getVetoElements(editor).has(anc.type)) return true;
    const behavior = editor.read.schema.getElementBehavior(anc);
    if (behavior.readOnly) return true;
    if ((anc as Record<string, unknown>).locked === true) return true;
  }

  if (editor.read.selection.isCollapsed()) {
    const activeMarks = editor.read.marks();
    if (activeMarks) {
      for (const mark of DEFAULT_VETO_MARKS) {
        if (activeMarks[mark]) return true;
      }
    }
  }

  if (comparePoints(start, end) < 0) {
    const first = start.path.at(-1) ?? 0;
    const last = end.path.at(-1) ?? 0;
    for (let index = first; index <= last; index += 1) {
      const leaf = editor.read.node([...parentPath, index], root);
      if (!leaf || !isTextNode(leaf)) continue;
      const sliceStart = index === first ? start.offset : 0;
      const sliceEnd = index === last ? end.offset : leaf.text.length;
      if (sliceEnd <= sliceStart) continue;
      for (const mark of DEFAULT_VETO_MARKS) {
        if ((leaf as Record<string, unknown>)[mark]) return true;
      }
    }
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
  if (!sel || sel.rangeCount === 0 || !sel.focusNode) return null;
  if (!editable.contains(sel.focusNode)) return null;

  let startNode: Node | null = null;
  let startOffset = 0;

  const domPt = editor.api?.dom?.resolveDOMPoint?.(fromPoint) as
    | readonly [Node, number]
    | { readonly node: Node; readonly offset: number }
    | null
    | undefined;
  if (Array.isArray(domPt) && domPt[0]) {
    startNode = domPt[0];
    startOffset = domPt[1];
  } else if (domPt && typeof domPt === 'object' && 'node' in domPt) {
    startNode = domPt.node;
    startOffset = domPt.offset;
  }

  if (!startNode) {
    const leaf = editor.read.node(fromPoint.path, root);
    const key = leaf ? editor.read.key(leaf, root) : null;
    if (key !== null && key !== undefined) {
      const keyStr = String(key);
      const safeKey =
        typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(keyStr)
          : keyStr.replace(/["\\]/g, '\\$&');
      const host = editable.querySelector<HTMLElement>(
        `[data-editor-node="text"][data-editor-node-key="${safeKey}"]`
      );
      if (host) {
        const walker = doc.createTreeWalker(host, NodeFilter.SHOW_TEXT);
        let remaining = fromPoint.offset;
        let current = walker.nextNode();
        while (current) {
          const textData = current.textContent ?? '';
          const zwsPrefix = textData.startsWith('\uFEFF') ? 1 : 0;
          const visibleLen = textData.length - zwsPrefix;
          if (remaining <= visibleLen) {
            startNode = current;
            startOffset = remaining + zwsPrefix;
            break;
          }
          remaining -= visibleLen;
          current = walker.nextNode();
        }
      }
    }
  }

  if (!startNode || !editable.contains(startNode)) return null;

  try {
    const range = doc.createRange();
    range.setStart(startNode, startOffset);
    range.setEnd(sel.focusNode, sel.focusOffset);
    if (range.collapsed) return '';
    return range.toString().replace(/\uFEFF/g, '');
  } catch {
    return null;
  }
}

function extractTypedInsertion(commit: Commit): TypedInsertion | null {
  const origin = commit.meta?.origin;
  if (!origin || !TYPED_ORIGINS.has(origin)) return null;

  const sel = commit.selectionAfter;
  if (!sel || sel.kind !== 'text' || !pointEquals(sel.anchor, sel.focus)) {
    return null;
  }

  const root = normalizeRoot(sel.root);
  let totalInserted = 0;
  let insertStart: Point | null = null;

  for (const step of commit.steps) {
    if (step.kind === 'spliceText' && step.insert.length > 0) {
      if (normalizeRoot(step.root) !== root) continue;
      if (!insertStart) {
        insertStart = { offset: step.offset, path: step.path };
      }
      totalInserted += step.insert.length;
    } else if (step.kind === 'spliceChildren' && step.insert.length > 0) {
      if (normalizeRoot(step.root) !== root) continue;
      for (let i = 0; i < step.insert.length; i += 1) {
        const child = step.insert[i];
        if (isTextNode(child) && child.text.length > 0) {
          if (!insertStart) {
            insertStart = { offset: 0, path: [...step.path, step.index + i] };
          }
          totalInserted += child.text.length;
        }
      }
    }
  }

  if ((totalInserted <= 0 || !insertStart) && commit.steps.length === 0) {
    const getLeafAt = (
      doc: Commit['before'],
      path: Path,
      targetRoot: string | undefined
    ): TextNode | null => {
      let children: readonly Descendant[] | undefined =
        targetRoot !== undefined
          ? doc.roots && Object.hasOwn(doc.roots, targetRoot)
            ? doc.roots[targetRoot]
            : undefined
          : doc.children;
      let cur: Descendant | undefined;
      for (let i = 0; i < path.length; i += 1) {
        cur = children?.[path[i]];
        if (!cur) return null;
        if (i < path.length - 1) {
          if (!isElementNode(cur)) return null;
          ({ children } = cur);
        }
      }
      return cur && isTextNode(cur) ? cur : null;
    };

    const afterLeaf = getLeafAt(commit.after, sel.focus.path, root);
    const beforeLeaf = getLeafAt(commit.before, sel.focus.path, root);
    const selBefore = commit.selectionBefore;
    if (
      afterLeaf &&
      beforeLeaf &&
      selBefore &&
      selBefore.kind === 'text' &&
      normalizeRoot(selBefore.root) === root &&
      pathEquals(selBefore.anchor.path, sel.focus.path) &&
      pathEquals(selBefore.focus.path, sel.focus.path)
    ) {
      const startOff = Math.min(
        selBefore.anchor.offset,
        selBefore.focus.offset
      );
      const endOff = Math.max(selBefore.anchor.offset, selBefore.focus.offset);
      const insertedLen = sel.focus.offset - startOff;
      if (
        insertedLen > 0 &&
        afterLeaf.text.length ===
          beforeLeaf.text.length - (endOff - startOff) + insertedLen &&
        afterLeaf.text.slice(0, startOff) ===
          beforeLeaf.text.slice(0, startOff) &&
        afterLeaf.text.slice(sel.focus.offset) === beforeLeaf.text.slice(endOff)
      ) {
        insertStart = { offset: startOff, path: sel.focus.path };
        totalInserted = insertedLen;
      }
    } else if (afterLeaf && !beforeLeaf && sel.focus.offset > 0) {
      insertStart = { offset: 0, path: sel.focus.path };
      totalInserted = sel.focus.offset;
    } else if (
      afterLeaf &&
      beforeLeaf &&
      afterLeaf.text.length > beforeLeaf.text.length
    ) {
      const delta = afterLeaf.text.length - beforeLeaf.text.length;
      const startOff = sel.focus.offset - delta;
      if (
        startOff >= 0 &&
        afterLeaf.text.slice(0, startOff) ===
          beforeLeaf.text.slice(0, startOff) &&
        afterLeaf.text.slice(sel.focus.offset) ===
          beforeLeaf.text.slice(startOff)
      ) {
        insertStart = { offset: startOff, path: sel.focus.path };
        totalInserted = delta;
      }
    }
  }

  if (totalInserted <= 0 || !insertStart) return null;

  return {
    caret: sel.focus,
    insertStart,
    length: totalInserted,
    root,
  };
}

class ComboboxOwner {
  private readonly replaced = new Map<string, string | null>();
  private readonly written = new Map<string, string | null>();
  private readonly listeners = new Set<() => void>();
  private readonly popupListeners = new Map<ComboboxPopup, Set<() => void>>();
  private activePublishedPopup: ComboboxPopup | null = null;
  private composing = false;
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

    this.view.api?.react?.settleInput?.();
    const { policy } = popup;

    try {
      this.view.tx(
        (tx) => {
          const { trigger } = occurrence;
          const { typedExtent } = occurrence;
          const sel = this.view.read.selection();

          if (
            !trigger ||
            !typedExtent ||
            !sel ||
            sel.kind !== 'text' ||
            !pointEquals(sel.anchor, sel.focus) ||
            !this.isEditable()
          ) {
            throw REFUSED;
          }

          const caretRoot = normalizeRoot(sel.root);
          const [triggerStart] = rangeEdges(trigger);
          const [, typedExtentEnd] = rangeEdges(typedExtent);

          if (
            hasComboboxVetoAt(this.view, triggerStart, sel.focus, caretRoot) ||
            readComboboxQuery(
              this.view,
              {
                caret: sel.focus,
                caretRoot,
                trigger,
                triggerText: occurrence.triggerText,
                typedExtentEnd,
              },
              policy
            ) !== expected.query
          ) {
            throw REFUSED;
          }

          if (comparePoints(triggerStart, sel.focus) < 0) {
            tx.text.delete({
              at: { anchor: triggerStart, focus: sel.focus },
              ...(caretRoot ? { root: caretRoot } : {}),
            });
          }
          tx.setSelection({
            anchor: triggerStart,
            focus: triggerStart,
            kind: 'text',
            ...(caretRoot ? { root: caretRoot } : {}),
          });

          const result: unknown = callback(tx);
          if (result === false) throw REFUSED;
          if (isThenable(result)) {
            throw new TypeError('A combobox completion must be synchronous.');
          }
        },
        { merge: false, origin: 'combobox:complete' }
      );
    } catch (error) {
      if (error === REFUSED) return false;
      throw error;
    }

    this.close();
    return true;
  }

  dismiss(popup: ComboboxPopup): void {
    if (this.occurrence?.popup === popup) this.close();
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
    };
  }

  subscribe = (listener: () => void, popup?: ComboboxPopup): (() => void) => {
    if (!popup) {
      this.listeners.add(listener);
      return () => {
        this.listeners.delete(listener);
      };
    }

    let bucket = this.popupListeners.get(popup);
    if (!bucket) {
      bucket = new Set();
      this.popupListeners.set(popup, bucket);
    }
    bucket.add(listener);

    return () => {
      bucket.delete(listener);
      if (bucket.size === 0) this.popupListeners.delete(popup);
    };
  };

  syncAria(): void {
    const popup = this.match ? this.occurrence?.popup : undefined;
    if (!popup && this.replaced.size === 0) return;

    const currentLabel = this.element.getAttribute('aria-label');
    const hasAppLabel =
      this.element.hasAttribute('aria-labelledby') ||
      (currentLabel !== null &&
        !(
          this.replaced.has('aria-label') &&
          currentLabel === this.written.get('aria-label')
        ));
    const next: Record<string, string | null> = popup
      ? {
          'aria-autocomplete': 'list',
          'aria-expanded': String(popup.open),
          'aria-haspopup': 'listbox',
          'aria-multiline': null,
          role: 'combobox',
          ...(hasAppLabel
            ? {}
            : { 'aria-label': popup.policy.label || 'Autocomplete' }),
          ...(popup.open
            ? {
                'aria-controls': popup.listboxId,
                ...(popup.activeOptionId
                  ? { 'aria-activedescendant': popup.activeOptionId }
                  : {}),
              }
            : {}),
        }
      : {};

    for (const [name, original] of this.replaced) {
      if (name in next) continue;
      if (
        this.element.getAttribute(name) === this.written.get(name) ||
        ((!popup || !popup.open) &&
          (name === 'aria-controls' || name === 'aria-activedescendant'))
      ) {
        this.writeAttr(name, original);
      }
      this.replaced.delete(name);
      this.written.delete(name);
    }
    if (!popup || !popup.open) {
      const ctrl = this.element.getAttribute('aria-controls');
      if (
        ctrl !== null &&
        this.popups.some((candidate) => candidate.listboxId === ctrl)
      ) {
        this.element.removeAttribute('aria-controls');
        this.element.removeAttribute('aria-activedescendant');
      }
    }
    for (const [name, value] of Object.entries(next)) {
      const current = this.element.getAttribute(name);
      if (!this.replaced.has(name) || current !== this.written.get(name)) {
        this.replaced.set(name, current);
      }
      this.writeAttr(name, value);
      this.written.set(name, value);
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

  private isAnotherEditorFocused(): boolean {
    const active = getDeepActiveElement(this.element.ownerDocument);
    return (
      Boolean(active?.closest('[data-editor="true"]')) &&
      !this.element.contains(active)
    );
  }

  private isEditable(): boolean {
    return (
      this.element.isConnected &&
      !this.view.read.readOnly() &&
      this.element.getAttribute('contenteditable') !== 'false'
    );
  }

  private isElementFocused(): boolean {
    const active = getDeepActiveElement(this.element.ownerDocument);
    return (
      active !== null &&
      (active === this.element || this.element.contains(active))
    );
  }

  private writeAttr(name: string, value: string | null): void {
    if (value === null) {
      this.element.removeAttribute(name);
    } else if (this.element.getAttribute(name) !== value) {
      this.element.setAttribute(name, value);
    }
  }

  private mapOccurrenceAcrossSteps(steps: readonly Step[]): void {
    const { occurrence } = this;
    if (!occurrence || steps.length === 0) return;

    let { trigger } = occurrence;
    let { typedExtent } = occurrence;

    for (const step of steps) {
      if (trigger) {
        trigger = mapTriggerRange(trigger, step);
      }
      if (typedExtent) {
        typedExtent = mapTypedExtentRange(typedExtent, step);
      }
    }

    occurrence.trigger = trigger;
    occurrence.typedExtent = typedExtent;
  }

  private onTyped(insertion: TypedInsertion): void {
    if (
      !this.isElementFocused() ||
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

    let latest: { popup: ComboboxPopup; trigger: TrackedRange } | null = null;

    for (const popup of this.popups) {
      const { policy } = popup;
      const trigger = findTypedTrigger(this.view, insertion, policy);
      if (!trigger) continue;

      const [triggerStart] = rangeEdges(trigger);
      if (
        (!latest ||
          comparePoints(triggerStart, rangeEdges(latest.trigger)[0]) > 0) &&
        !hasComboboxVetoAt(
          this.view,
          triggerStart,
          insertion.caret,
          insertion.root
        ) &&
        (!policy.triggerQuery || policy.triggerQuery(this.view))
      ) {
        latest = { popup, trigger };
      }
    }

    if (latest) {
      const { popup, trigger } = latest;
      const [triggerStart, triggerEnd] = rangeEdges(trigger);
      const maxTriggerLen = normalizeTriggers(popup.policy.trigger).reduce(
        (max, trig) => Math.max(max, trig.length),
        0
      );
      const triggerRun = readTriggerAndQuery(
        this.view,
        triggerStart,
        triggerEnd,
        triggerEnd,
        maxTriggerLen,
        insertion.root
      );
      if (!triggerRun) return;

      this.occurrence = {
        popup,
        trigger,
        triggerText: triggerRun.trigger,
        typedExtent: {
          anchor: triggerStart,
          focus: insertion.caret,
          root: insertion.root,
        },
      };
      this.match = null;
      return;
    }

    const activeOccurrence = this.occurrence;
    const prevTrigger = activeOccurrence?.trigger ?? null;
    const prevTypedExtent = activeOccurrence?.typedExtent ?? null;
    if (activeOccurrence && prevTrigger && prevTypedExtent) {
      const [triggerStart] = rangeEdges(prevTrigger);
      const [, typedEnd] = rangeEdges(prevTypedExtent);
      if (
        prevTypedExtent.root === insertion.root &&
        comparePoints(insertion.caret, typedEnd) > 0 &&
        isAdjacentTextBoundary(
          this.view,
          typedEnd,
          insertion.insertStart,
          insertion.root
        )
      ) {
        activeOccurrence.typedExtent = {
          anchor: triggerStart,
          focus: insertion.caret,
          root: insertion.root,
        };
      }
    }
  }

  private onCommit(commit: Commit): void {
    if (commit.meta?.origin === 'input:compositionEnd') {
      this.composing = false;
      this.preeditData = '';
    }
    this.mapOccurrenceAcrossSteps(commit.steps);
    const insertion = extractTypedInsertion(commit);
    if (insertion) {
      this.onTyped(insertion);
    }
    this.refresh();
  }

  private onKeyDown(event: KeyboardEvent): boolean {
    const popup = this.match ? this.occurrence?.popup : undefined;
    const legacyKeyCode = (event as { readonly keyCode?: number }).keyCode;
    const isComposingEvent =
      this.composing ||
      event.isComposing ||
      event.key === 'Process' ||
      legacyKeyCode === 229;

    if (
      !popup?.open ||
      !POPUP_KEYS.has(event.key) ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      isComposingEvent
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

    const prevPopup = this.activePublishedPopup;
    const nextPopup = this.match ? (this.occurrence?.popup ?? null) : null;
    this.activePublishedPopup = nextPopup;

    if (prevPopup && prevPopup !== nextPopup) {
      const prevBucket = this.popupListeners.get(prevPopup);
      if (prevBucket) {
        for (const listener of prevBucket) listener();
      }
    }
    if (nextPopup) {
      const nextBucket = this.popupListeners.get(nextPopup);
      if (nextBucket) {
        for (const listener of nextBucket) listener();
      }
    }
    for (const listener of this.listeners) listener();
  }

  private offer(occurrence: Occurrence, match: ComboboxMatch): ComboboxMatch {
    occurrenceOf.set(match, occurrence);
    return match;
  }

  private read(): ComboboxMatch | null {
    const { occurrence } = this;
    if (!occurrence || !occurrence.trigger || !occurrence.typedExtent) {
      return null;
    }

    const sel = this.view.read.selection();
    const { policy } = occurrence.popup;
    if (
      !sel ||
      sel.kind !== 'text' ||
      !pointEquals(sel.anchor, sel.focus) ||
      !this.isEditable() ||
      this.isAnotherEditorFocused()
    ) {
      return null;
    }

    const caretRoot = normalizeRoot(sel.root);
    const [triggerStart, triggerEnd] = rangeEdges(occurrence.trigger);
    const [, typedExtentEnd] = rangeEdges(occurrence.typedExtent);

    if (hasComboboxVetoAt(this.view, triggerStart, sel.focus, caretRoot)) {
      return null;
    }

    const query = readComboboxQuery(
      this.view,
      {
        caret: sel.focus,
        caretRoot,
        trigger: occurrence.trigger,
        triggerText: occurrence.triggerText,
        typedExtentEnd,
      },
      policy
    );

    if (query === null) {
      return this.composing && this.match !== null
        ? this.offer(occurrence, { ...this.match, composing: true })
        : null;
    }

    let resolvedQuery = query;
    if (this.composing) {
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
        resolvedQuery = domPreview;
      } else if (this.preeditData.length > 0) {
        const candidate = `${query}${this.preeditData}`;
        if (isComboboxQuery(candidate, policy)) {
          resolvedQuery = candidate;
        }
      }
    }

    return this.offer(occurrence, {
      composing: this.composing,
      query: resolvedQuery,
      range: { anchor: triggerStart, focus: sel.focus },
      trigger: occurrence.triggerText,
    });
  }

  private start(): void {
    const unsubscribe = this.view.subscribe((commit) => {
      this.onCommit(commit);
    });

    const onCompStart = () => {
      this.composing = true;
      this.preeditData = '';
      if (this.occurrence) this.refresh();
    };
    const onCompUpdate = (event: Event) => {
      this.composing = true;
      const { data } = event as CompositionEvent;
      this.preeditData = typeof data === 'string' ? data : '';
      if (this.occurrence) this.refresh();
    };
    const onInput = (event: Event) => {
      if (
        this.occurrence &&
        (this.composing || (event as InputEvent).isComposing)
      ) {
        this.refresh();
      }
    };
    const onCompEnd = () => {
      this.composing = false;
      this.preeditData = '';
      if (this.occurrence) {
        this.refresh();
        queueMicrotask(() => {
          if (!this.composing && this.occurrence) this.refresh();
        });
      }
    };
    const onBlur = () => {
      if (this.composing) {
        this.composing = false;
        this.preeditData = '';
        if (this.occurrence) this.refresh();
      }
    };
    const onKeyDownDom = (event: KeyboardEvent) => {
      if (this.onKeyDown(event)) {
        // native-override: combobox popup consumes navigation and selection keys before editor input runs
        event.preventDefault();
        event.stopImmediatePropagation();
        event.stopPropagation();
      }
    };
    const onFocusIn = () => {
      this.refresh();
    };

    const { ownerDocument } = this.element;
    const shadowRoots = getShadowRoots(this.element, ownerDocument.defaultView);

    this.element.addEventListener('compositionstart', onCompStart);
    this.element.addEventListener('compositionupdate', onCompUpdate);
    this.element.addEventListener('input', onInput);
    this.element.addEventListener('compositionend', onCompEnd);
    this.element.addEventListener('blur', onBlur);
    this.element.addEventListener('keydown', onKeyDownDom, true);
    ownerDocument.addEventListener('focusin', onFocusIn);
    for (const shadowRoot of shadowRoots) {
      shadowRoot.addEventListener('focusin', onFocusIn);
    }

    this.stop = () => {
      unsubscribe();
      this.element.removeEventListener('compositionstart', onCompStart);
      this.element.removeEventListener('compositionupdate', onCompUpdate);
      this.element.removeEventListener('input', onInput);
      this.element.removeEventListener('compositionend', onCompEnd);
      this.element.removeEventListener('blur', onBlur);
      this.element.removeEventListener('keydown', onKeyDownDom, true);
      ownerDocument.removeEventListener('focusin', onFocusIn);
      for (const shadowRoot of shadowRoots) {
        shadowRoot.removeEventListener('focusin', onFocusIn);
      }
      this.close();
    };
  }
}

function getComboboxOwner(view: Editor, element: HTMLElement): ComboboxOwner {
  let owner = owners.get(element);
  if (!owner) {
    owner = new ComboboxOwner(view, element);
    owners.set(element, owner);
  }
  return owner;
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
  const latest = useRef<{
    onKeyDown: UseComboboxOptions['onKeyDown'];
    policy: ComboboxPolicy;
  }>({
    onKeyDown,
    policy: {
      label,
      maxQueryLength,
      queryPattern,
      trigger,
      triggerPreviousCharPattern,
      triggerQuery,
    },
  });
  const popupStateRef = useRef<{
    activeOptionId: string | null;
    open: boolean;
  }>({ activeOptionId: null, open: true });
  const ownerRef = useRef<ComboboxOwner | null>(null);
  const popup = useMemo<ComboboxPopup>(
    () => ({
      get activeOptionId() {
        return popupStateRef.current.activeOptionId;
      },
      listboxId,
      onKeyDown: (event) => latest.current.onKeyDown?.(event) ?? false,
      get open() {
        return popupStateRef.current.open;
      },
      get policy() {
        return latest.current.policy;
      },
    }),
    [listboxId]
  );
  const [owner, setOwner] = useState<ComboboxOwner | null>(null);

  useIsomorphicLayoutEffect(() => {
    const element = editableRef.current;
    if (!element) return undefined;

    const nextOwner = getComboboxOwner(view, element);
    const unmount = nextOwner.mount(popup);
    ownerRef.current = nextOwner;
    setOwner(nextOwner);

    return () => {
      unmount();
      ownerRef.current = null;
      setOwner(null);
    };
  }, [editableRef, popup, view]);

  useIsomorphicLayoutEffect(() => {
    const prev = latest.current.policy;
    const nextPolicy: ComboboxPolicy = {
      label,
      maxQueryLength,
      queryPattern,
      trigger,
      triggerPreviousCharPattern,
      triggerQuery,
    };

    latest.current = { onKeyDown, policy: nextPolicy };

    const policyChanged =
      !sameTriggers(prev.trigger, trigger) ||
      prev.queryPattern !== queryPattern ||
      prev.maxQueryLength !== maxQueryLength;

    if (policyChanged) {
      ownerRef.current?.refresh();
    }
    ownerRef.current?.syncAria();
  });

  const subscribeMatch = useCallback(
    (listener: () => void) =>
      owner ? owner.subscribe(listener, popup) : SUBSCRIBE_NONE(),
    [owner, popup]
  );
  const match = useSyncExternalStore(
    subscribeMatch,
    () => owner?.getMatch(popup) ?? null,
    () => null
  );
  const complete = useCallback(
    (expected: ComboboxMatch, callback: ComboboxCompletion) =>
      owner?.complete(popup, expected, callback) ?? false,
    [owner, popup]
  );
  const dismiss = useCallback(() => {
    owner?.dismiss(popup);
  }, [owner, popup]);
  const syncPopup = useCallback((next: ComboboxPopupState) => {
    const prev = popupStateRef.current;
    const open = next.open === undefined ? prev.open : next.open;
    const activeOptionId =
      next.activeOptionId === undefined
        ? prev.activeOptionId
        : next.activeOptionId;
    const changed =
      prev.activeOptionId !== activeOptionId || prev.open !== open;
    popupStateRef.current = { activeOptionId, open };
    if (changed || !open) {
      ownerRef.current?.syncAria();
    }
  }, []);

  return useMemo(
    () => ({ complete, dismiss, listboxId, match, syncPopup }),
    [complete, dismiss, listboxId, match, syncPopup]
  );
}
