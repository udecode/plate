import type React from 'react';

import {
  childrenGet,
  type Commit,
  type Descendant,
  type Editor,
  focusEditor,
  getEditableElement,
  getEditorRootElement,
  hasPlugin,
  isEditorComposing,
  isElementNode,
  isTextNode,
  nodeGet,
  nodeKey,
  pathPrevious,
  type Point,
  pointsEnd,
  type Range,
  rangeIsCollapsed,
  redrawEditorBlocks,
  resolveDOMPoint,
  selectionGet,
  selectionSet,
  settleInput,
  textDelete,
  textInsert,
  type Transaction,
} from '../../../core';
import { comparePoints } from '../../../core/clone';
import { normalizeRoot } from '../../../core/step-validate';
import { isComposingKeyEvent } from '../../../dom/composing-key';
import { isOwnEditableActive } from '../../../dom/editing-host';
import { getActiveElement } from '../../../dom/platform';
import { notifyRootFocusListeners } from '../../../dom/roots/state';
import { getOrCreateDomRuntime } from '../../../react/dom-state';
import {
  type ComboboxPolicy,
  extractComboboxTypedInsertion,
  findTypedTrigger,
  hasComboboxVetoAt,
  isComboboxQuery,
  mapTrackedRange,
  pointEquals,
  rangeEdges,
  readComboboxQuery,
  stateless,
  type TrackedRange,
  type TypedInsertion,
  walkSiblingLeafSlices,
} from './matcher.internal';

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
  /** Insert `trigger` into the document before opening. Defaults to `true`. */
  insertTrigger?: boolean;
  /** Insert a leading space after non-whitespace text or an inline element. Defaults to `true`. */
  leadingSpace?: boolean;
}>;

export type ComboboxPopup = {
  activeOptionId: string | null;
  activeValue: string | null;
  busy: boolean;
  hasOptions: boolean;
  readonly listboxId: string;
  readonly listeners: Set<() => void>;
  onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => boolean;
  open: boolean;
  policy: ComboboxPolicy;
};

type Occurrence = {
  readonly insertedTriggerText: string;
  readonly popup: ComboboxPopup;
  trigger: TrackedRange | null;
  readonly triggerText: string;
  typedExtent: TrackedRange | null;
};

const POPUP_KEYS = new Set(
  'ArrowDown ArrowLeft ArrowRight ArrowUp Backspace Enter Escape Tab'.split(' ')
);
const REFUSED = new Error('combobox completion refused');

const ownersByElement = new WeakMap<Element, ComboboxOwner>();
const ownersByEditor = new WeakMap<Editor, Set<ComboboxOwner>>();
const occurrenceOf = new WeakMap<ComboboxMatch, Occurrence>();

const sameOffer = (a: ComboboxMatch, b: ComboboxMatch) =>
  a.query === b.query && a.trigger === b.trigger;

const sameMatch = (a: ComboboxMatch | null, b: ComboboxMatch) =>
  a !== null &&
  sameOffer(a, b) &&
  a.composing === b.composing &&
  pointEquals(a.range.anchor, b.range.anchor) &&
  pointEquals(a.range.focus, b.range.focus);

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

export function getOrCreateOwner(
  view: Editor,
  element: HTMLElement
): ComboboxOwner {
  let owner = ownersByElement.get(element);
  if (!owner) {
    owner = new ComboboxOwner(view, element);
    ownersByElement.set(element, owner);
  }
  let bucket = ownersByEditor.get(view);
  if (!bucket) {
    bucket = new Set();
    ownersByEditor.set(view, bucket);
  }
  bucket.add(owner);
  return owner;
}

export function resolveOwnerForEditor(editor: Editor): ComboboxOwner | null {
  const bucket = ownersByEditor.get(editor);
  if (bucket && bucket.size > 0) {
    for (const owner of bucket) {
      if (owner.hasFocus()) return owner;
    }
    for (const owner of bucket) {
      if (owner.hasOpenOccurrence()) return owner;
    }
    const el = getEditableElement(editor) ?? getEditorRootElement(editor);
    if (el) {
      const matched = ownersByElement.get(el);
      if (matched && bucket.has(matched)) return matched;
    }
    return bucket.values().next().value ?? null;
  }
  const el = getEditableElement(editor) ?? getEditorRootElement(editor);
  return el ? (ownersByElement.get(el) ?? null) : null;
}

export class ComboboxOwner {
  private readonly aria = new Map<
    string,
    { orig: string | null; val: string | null }
  >();
  private activeEmptyTrigger = false;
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

  hasFocus(): boolean {
    return isOwnEditableActive(this.element, this.activeElement());
  }

  hasOpenOccurrence(): boolean {
    return Boolean(this.match && this.occurrence);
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
    if (!this.isEditable() || !this.hasFocus()) return null;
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
      if (ownersByElement.get(this.element) === this) {
        ownersByElement.delete(this.element);
      }
      const bucket = ownersByEditor.get(this.view);
      if (bucket) {
        bucket.delete(this);
        if (bucket.size === 0) ownersByEditor.delete(this.view);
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
    if (!this.hasFocus()) this.element.focus();
    if (!this.hasFocus()) return false;

    const selection = selectionGet(this.view);
    const textSel = selection?.kind === 'text' ? selection : null;
    const root = textSel ? normalizeRoot(textSel.root) : undefined;
    const docEnd = textSel ? null : pointsEnd(this.view, []);
    const [anchorPoint, endPoint] = textSel
      ? rangeEdges(textSel)
      : ([docEnd, docEnd] as const);
    if (
      !anchorPoint ||
      !endPoint ||
      hasComboboxVetoAt(this.view, anchorPoint, endPoint, root)
    ) {
      return false;
    }

    const insertTrigger = options?.insertTrigger !== false;
    const leaf = nodeGet(this.view, anchorPoint.path, root);
    let prevChar = '';
    if (leaf && isTextNode(leaf) && anchorPoint.offset > 0) {
      prevChar = leaf.text[anchorPoint.offset - 1] ?? '';
    } else if (anchorPoint.offset === 0 && (anchorPoint.path.at(-1) ?? 0) > 0) {
      const prev = nodeGet(this.view, pathPrevious(anchorPoint.path), root);
      prevChar =
        prev && isElementNode(prev)
          ? '\uFFFC'
          : prev && isTextNode(prev)
            ? (prev.text.at(-1) ?? '')
            : '';
    }

    const needsLeadingSpace =
      insertTrigger &&
      options?.leadingSpace !== false &&
      prevChar !== '' &&
      !/\s/.test(prevChar);
    const effectivePrevChar = needsLeadingSpace ? ' ' : prevChar;
    const matched = this.popups.reduce<readonly [ComboboxPopup, string] | null>(
      (found, popup) => {
        if (found) return found;
        const { policy } = popup;
        const hit = policy.triggers.find(
          (t) =>
            trigger === t ||
            (insertTrigger &&
              trigger.startsWith(t) &&
              isComboboxQuery(trigger.slice(t.length), policy))
        );
        const prevPat = policy.triggerPreviousCharPattern
          ? stateless(policy.triggerPreviousCharPattern)
          : null;
        return hit &&
          (!prevPat || prevPat.test(effectivePrevChar)) &&
          (!policy.triggerQuery || policy.triggerQuery(this.view))
          ? [popup, hit]
          : null;
      },
      null
    );
    if (!matched) return false;

    if (insertTrigger || !textSel || !rangeIsCollapsed(textSel)) {
      this.view.tx(
        (tx) => {
          const curSel = tx.selection();
          if (!curSel || curSel.kind !== 'text') {
            const end = pointsEnd(tx, []);
            if (end) selectionSet(tx, { anchor: end, focus: end });
            else return;
          } else if (!rangeIsCollapsed(curSel)) {
            textDelete(tx, { at: curSel });
          }
          if (insertTrigger) {
            textInsert(tx, needsLeadingSpace ? ` ${trigger}` : trigger);
          }
        },
        { merge: false, origin: 'combobox:trigger' }
      );
    }

    if (!insertTrigger) {
      const nextSel = selectionGet(this.view);
      if (nextSel?.kind !== 'text' || !rangeIsCollapsed(nextSel)) return false;
      const zeroRange: TrackedRange = {
        anchor: nextSel.focus,
        focus: nextSel.focus,
        root: normalizeRoot(nextSel.root),
      };
      this.lastSeenChildren = childrenGet(this.view);
      this.occurrence = {
        insertedTriggerText: '',
        popup: matched[0],
        trigger: zeroRange,
        triggerText: matched[1],
        typedExtent: zeroRange,
      };
      this.match = null;
      this.refresh();
    }

    focusEditor(this.view);
    return Boolean(this.getActiveState());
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
    getActiveElement(this.element.ownerDocument);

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
    const { insertedTriggerText, popup, trigger, triggerText, typedExtent } =
      occ;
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
        !isOwnEditableActive(this.element, active))
    ) {
      return null;
    }
    const caret = sel.focus;
    const caretRoot = normalizeRoot(sel.root);
    const [triggerStart, triggerEnd] = rangeEdges(trigger);
    if (hasComboboxVetoAt(this.view, triggerStart, caret, caretRoot)) {
      return null;
    }
    const query = readComboboxQuery(
      this.view,
      trigger,
      triggerText,
      caret,
      typedExtent,
      popup.policy,
      caretRoot,
      insertedTriggerText
    );
    return { caret, caretRoot, query, triggerEnd, triggerStart };
  }

  private onTyped(insertion: TypedInsertion): void {
    if (
      !this.hasFocus() ||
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
        insertedTriggerText: latest.text,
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
      const empty = !occurrence.insertedTriggerText;
      for (const step of commit.steps) {
        if (occurrence.trigger) {
          occurrence.trigger = mapTrackedRange(
            occurrence.trigger,
            step,
            empty ? 'empty-trigger' : 'trigger'
          );
        }
        if (occurrence.typedExtent) {
          occurrence.typedExtent = mapTrackedRange(
            occurrence.typedExtent,
            step,
            'extent',
            empty
          );
        }
      }
    }
    if (this.view.lastCommit()?.version === commit.version) {
      const insertion = extractComboboxTypedInsertion(commit);
      if (insertion) this.onTyped(insertion);
    }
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
      isComposingKeyEvent(event)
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
    const nextEmpty = Boolean(
      this.match && !this.occurrence?.insertedTriggerText
    );
    this.activePublishedPopup = next;
    if (this.activeEmptyTrigger !== nextEmpty) {
      this.activeEmptyTrigger = nextEmpty;
      getOrCreateDomRuntime(this.view).comboboxOpen = nextEmpty;
      if (hasPlugin(this.view, 'block_placeholder')) {
        notifyRootFocusListeners(this.view);
        redrawEditorBlocks(this.view);
      }
    }
    for (const p of prev === next ? [next] : [prev, next]) {
      if (p) for (const fn of p.listeners) fn();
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
