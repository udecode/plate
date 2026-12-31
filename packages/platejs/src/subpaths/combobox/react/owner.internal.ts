import type React from 'react';

import {
  allBlocks,
  blockOf,
  deleteRange,
  type Editor,
  ends,
  insertText,
  isCollapsed,
  point,
  type Point,
  rangeOf,
  type Receipt,
  select,
  selectionOf,
  span,
  type Span,
  textOf,
  type Transaction,
} from '../../../core';
import { selectionRoot } from '../../../core/tree-selection';
import {
  focusEditor,
  getActiveElement,
  getEditableElement,
  isComposingKeyEvent,
  mountedOf,
} from '../../../dom';
import { subscribeTypedText } from '../../../lib/typed-text';
import {
  type ComboboxPolicy,
  findTypedTrigger,
  hasComboboxVetoAt,
  isComboboxQuery,
  mapTrackedRange,
  pointEquals,
  rangeEdges,
  readComboboxQuery,
  stateless,
} from './matcher.internal';

/** The open query an autocomplete popup offers options for. */
export type ComboboxMatch = Readonly<{
  /** True while an IME composes; `query` then previews the visible preedit. */
  composing: boolean;
  /** Text typed after the trigger. */
  query: string;
  /** Trigger and query; completion replaces this range. */
  range: Span;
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
  trigger: Span | null;
  readonly triggerText: string;
  typedExtent: Span | null;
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
    const el = getEditableElement(editor);
    if (el) {
      const matched = ownersByElement.get(el);
      if (matched && bucket.has(matched)) return matched;
    }
    return bucket.values().next().value ?? null;
  }
  const el = getEditableElement(editor);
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
  private match: ComboboxMatch | null = null;
  private occurrence: Occurrence | null = null;
  private pendingTypedLen = 0;
  private readonly popups: ComboboxPopup[] = [];
  private preeditData = '';
  private stop: (() => void) | null = null;
  readonly element: HTMLElement;
  readonly view: Editor;

  constructor(view: Editor, element: HTMLElement) {
    this.view = view;
    this.element = element;
  }

  hasFocus(): boolean {
    const active = getActiveElement(this.element.ownerDocument);
    if (!active || !this.element.contains(active)) return false;
    const ownerEditable = active.closest('[data-editor="true"]');
    return !ownerEditable || ownerEditable === this.element;
  }

  hasOpenOccurrence(): boolean {
    return this.occurrence !== null && this.match !== null;
  }

  getMatch(popup: ComboboxPopup): ComboboxMatch | null {
    return this.occurrence?.popup === popup ? this.match : null;
  }

  getActiveState(): ActiveComboboxState | null {
    if (!this.occurrence || !this.match) return null;
    const { popup } = this.occurrence;
    return {
      activeOptionId: popup.activeOptionId,
      activeValue: popup.activeValue,
      busy: popup.busy,
      hasOptions: popup.hasOptions,
      listboxId: popup.listboxId,
      match: this.match,
      open: popup.open,
      trigger: this.match.trigger,
    };
  }

  mount(popup: ComboboxPopup): () => void {
    this.popups.push(popup);
    if (this.popups.length === 1) this.attach();
    return () => {
      const idx = this.popups.indexOf(popup);
      if (idx !== -1) this.popups.splice(idx, 1);
      if (this.occurrence?.popup === popup) this.close();
      if (this.popups.length === 0) this.detach();
    };
  }

  dismiss(popup?: ComboboxPopup): void {
    if (!popup || this.occurrence?.popup === popup) this.close();
  }

  refresh(): void {
    this.recompute();
  }

  syncAria(): void {
    if (!this.occurrence || !this.match) {
      this.restoreAria();
      return;
    }
    const { popup } = this.occurrence;
    this.setAria('role', 'combobox');
    this.setAria('aria-autocomplete', 'list');
    if (
      !this.element.hasAttribute('aria-label') &&
      !this.element.hasAttribute('aria-labelledby')
    ) {
      this.setAria('aria-label', popup.policy.label);
    }
    if (!popup.open) {
      this.setAria('aria-expanded', 'false');
      this.clearAria('aria-controls');
      this.clearAria('aria-activedescendant');
      return;
    }
    this.setAria('aria-expanded', 'true');
    this.setAria('aria-controls', popup.listboxId);
    if (popup.activeOptionId) {
      this.setAria('aria-activedescendant', popup.activeOptionId);
    } else {
      this.clearAria('aria-activedescendant');
    }
  }

  private isViewReadOnly(): boolean {
    return (
      this.view.readOnly ||
      this.element.getAttribute('aria-readonly') === 'true' ||
      this.element.getAttribute('contenteditable') === 'false'
    );
  }

  openTrigger(trigger: string, options?: OpenComboboxTriggerOptions): boolean {
    if (this.isViewReadOnly() || this.composing) return false;
    const popup = this.popups.find((p) => p.policy.triggers.includes(trigger));
    if (!popup) return false;
    if (popup.policy.triggerQuery && !popup.policy.triggerQuery(this.view)) {
      return false;
    }

    const insertTrig = options?.insertTrigger !== false;
    const leadingSpace = options?.leadingSpace !== false;
    focusEditor(this.view);

    let caret = this.currentCaret();
    if (!caret) {
      const last = allBlocks(this.view).at(-1);
      if (!last) return false;
      caret = point(last.end, last.root);
      this.view.update((tx) => select(tx, caret), { save: false });
    }
    if (hasComboboxVetoAt(this.view, { anchor: caret, focus: caret })) {
      return false;
    }

    const block = blockOf(this.view, caret);
    const prevText =
      block && caret.pos > block.start
        ? textOf(this.view, span(block.start, caret.pos, block.root))
        : '';
    const prevChar = prevText.at(-1) ?? '';
    const prevPat = popup.policy.triggerPreviousCharPattern
      ? stateless(popup.policy.triggerPreviousCharPattern)
      : null;

    if (insertTrig) {
      const needSpace =
        leadingSpace && prevChar.length > 0 && !/\s/.test(prevChar);
      const inserted = needSpace ? ` ${trigger}` : trigger;
      if (prevPat && !needSpace && !prevPat.test(prevChar)) return false;
      const receipt = this.view.update(
        (tx) => {
          insertText(tx, inserted);
        },
        { merge: false }
      );
      if (!receipt) return false;
      const afterCaret = this.currentCaret();
      if (!afterCaret) return false;
      const trigSpan = span(
        afterCaret.pos - trigger.length,
        afterCaret.pos,
        afterCaret.root
      );
      this.openOccurrence(popup, trigSpan, trigger, trigger, trigSpan);
      return true;
    }

    if (prevPat && !prevPat.test(prevChar)) return false;
    const emptySpan = { anchor: caret, focus: caret };
    this.openOccurrence(popup, emptySpan, trigger, '', emptySpan);
    return true;
  }

  complete(
    popup: ComboboxPopup,
    expected: ComboboxMatch,
    callback: ComboboxCompletion
  ): boolean {
    if (
      this.completing ||
      this.isViewReadOnly() ||
      this.occurrence?.popup !== popup
    ) {
      return false;
    }
    const occ = occurrenceOf.get(expected);
    if (!occ || occ !== this.occurrence || !this.match) return false;
    if (!sameOffer(this.match, expected)) return false;

    const { range } = this.match;
    this.completing = true;
    let ok = false;
    try {
      const receipt = this.view.update((tx) => {
        deleteRange(tx, range);
        const result = callback(tx);
        if (result === false) throw REFUSED;
      });
      ok = receipt !== null;
    } catch (error) {
      if (error !== REFUSED) throw error;
      ok = false;
    } finally {
      this.completing = false;
    }
    if (ok) this.close();
    return ok;
  }

  private attach(): void {
    const ac = new AbortController();
    const { signal } = ac;

    const onKeyDown = (event: KeyboardEvent) => {
      if (
        !this.occurrence ||
        !this.match ||
        !this.occurrence.popup.open ||
        event.defaultPrevented ||
        isComposingKeyEvent(event) ||
        !POPUP_KEYS.has(event.key)
      ) {
        return;
      }
      const handled = this.occurrence.popup.onKeyDown(
        event as unknown as React.KeyboardEvent<HTMLDivElement>
      );
      if (handled) {
        // native-override: combobox popup owns arrow, enter, tab, and escape navigation while open
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.key === 'Escape') {
        // native-override: Escape closes the open combobox popup without triggering host blur
        event.preventDefault();
        event.stopPropagation();
        this.close();
      }
    };

    const onCompositionStart = () => {
      this.composing = true;
      this.preeditData = '';
      this.recompute();
    };
    const onCompositionUpdate = (event: CompositionEvent) => {
      this.preeditData = event.data ?? '';
      this.recompute();
    };
    const onCompositionEnd = () => {
      this.composing = false;
      this.preeditData = '';
      this.recompute();
    };
    const onFocusOut = () => {
      queueMicrotask(() => {
        if (!this.hasFocus()) this.close();
      });
    };
    const onFocusIn = (event: FocusEvent) => {
      if (!this.occurrence) return;
      const { target } = event;
      const el =
        target instanceof Element
          ? target
          : target instanceof Node
            ? target.parentElement
            : null;
      const ownerEditable = el?.closest('[data-editor="true"]');
      if (ownerEditable && ownerEditable !== this.element) {
        this.close();
      }
    };

    let clearPendingTimer: ReturnType<typeof setTimeout> | null = null;
    const cancelPendingTimer = () => {
      if (clearPendingTimer === null) return;
      globalThis.clearTimeout(clearPendingTimer);
      clearPendingTimer = null;
    };

    this.element.addEventListener(
      'beforeinput',
      (event: Event) => {
        const ie = event as InputEvent;
        const type = typeof ie.inputType === 'string' ? ie.inputType : '';
        cancelPendingTimer();
        if (
          !type ||
          type === 'insertText' ||
          type === 'insertCompositionText' ||
          type === 'insertReplacementText'
        ) {
          this.pendingTypedLen = Math.max(1, ie.data?.length ?? 1);
          clearPendingTimer = globalThis.setTimeout(() => {
            clearPendingTimer = null;
            this.pendingTypedLen = 0;
          }, 0);
        } else {
          this.pendingTypedLen = 0;
        }
      },
      { capture: true, signal }
    );
    signal.addEventListener('abort', cancelPendingTimer, { once: true });
    this.element.addEventListener('keydown', onKeyDown, {
      capture: true,
      signal,
    });
    this.element.addEventListener('compositionstart', onCompositionStart, {
      signal,
    });
    this.element.addEventListener('compositionupdate', onCompositionUpdate, {
      signal,
    });
    this.element.addEventListener('compositionend', onCompositionEnd, {
      signal,
    });
    this.element.addEventListener('focusout', onFocusOut, { signal });
    this.element.addEventListener('focusin', onFocusIn, { signal });

    const unsub = this.view.subscribe((receipt) => this.onCommit(receipt));
    const unsubTyped = subscribeTypedText(
      this.view,
      ({ editable, range, text }) => {
        this.pendingTypedLen = 0;
        if (this.completing || this.isViewReadOnly()) return;
        if (editable && editable !== this.element) return;
        if (!this.hasFocus()) return;
        const caret = this.currentCaret();
        if (!caret) return;
        const { from, to } = ends(range);
        const delta = Math.max(1, to - from, text.length);
        this.matchTypedTrigger(caret, delta);
      }
    );
    this.stop = () => {
      ac.abort();
      unsub();
      unsubTyped();
      this.restoreAria();
    };
  }

  private detach(): void {
    this.close();
    this.stop?.();
    this.stop = null;
  }

  private matchTypedTrigger(caret: Point, delta: number): boolean {
    if (delta <= 0 || delta > 16) return false;
    const existingTriggerStart = this.occurrence?.trigger
      ? ends(this.occurrence.trigger).from
      : -1;
    for (const popup of this.popups) {
      if (popup.policy.triggerQuery && !popup.policy.triggerQuery(this.view)) {
        continue;
      }
      const found = findTypedTrigger(this.view, caret, delta, popup.policy);
      if (!found) continue;
      if (this.occurrence && ends(found.range).from <= existingTriggerStart) {
        continue;
      }
      if (hasComboboxVetoAt(this.view, found.range)) continue;
      this.openOccurrence(
        popup,
        found.range,
        found.text,
        found.text,
        span(found.range.anchor.pos, caret.pos, caret.root)
      );
      return true;
    }
    return false;
  }

  private onCommit(receipt: Receipt): void {
    if (this.completing) return;
    if (this.occurrence) {
      const mode = this.activeEmptyTrigger ? 'empty-trigger' : 'trigger';
      const nextTrigger = this.occurrence.trigger
        ? mapTrackedRange(this.occurrence.trigger, receipt, mode)
        : null;
      const nextExtent = this.occurrence.typedExtent
        ? mapTrackedRange(this.occurrence.typedExtent, receipt, 'extent')
        : null;
      if (!nextTrigger || !nextExtent) {
        this.close();
      } else {
        this.occurrence.trigger = nextTrigger;
        this.occurrence.typedExtent = nextExtent;
        this.recompute();
      }
    }
    if (this.pendingTypedLen > 0 && !this.isViewReadOnly() && this.hasFocus()) {
      const delta = this.pendingTypedLen;
      this.pendingTypedLen = 0;
      const caret = this.currentCaret();
      if (caret) this.matchTypedTrigger(caret, delta);
    }
  }

  private currentCaret(): Point | null {
    const range = rangeOf(selectionOf(this.view));
    if (!range || !isCollapsed(range)) return null;
    const mounted = mountedOf(this.view, { root: selectionRoot(range) });
    if (mounted && mounted.host !== this.element) return null;
    return range.focus;
  }

  private openOccurrence(
    popup: ComboboxPopup,
    trigger: Span,
    triggerText: string,
    insertedTriggerText: string,
    typedExtent: Span
  ): void {
    this.activeEmptyTrigger = insertedTriggerText.length === 0;
    this.occurrence = {
      insertedTriggerText,
      popup,
      trigger,
      triggerText,
      typedExtent,
    };
    this.recompute();
  }

  private recompute(): void {
    const occ = this.occurrence;
    if (!occ || !occ.trigger || !occ.typedExtent || this.view.readOnly) {
      this.close();
      return;
    }
    const caret = this.currentCaret();
    if (!caret) {
      this.close();
      return;
    }
    const query = readComboboxQuery(
      this.view,
      occ.trigger,
      occ.triggerText,
      caret,
      occ.typedExtent,
      occ.popup.policy,
      occ.insertedTriggerText
    );
    if (query === null) {
      this.close();
      return;
    }
    const fullQuery = this.composing ? `${query}${this.preeditData}` : query;
    if (this.composing && !isComboboxQuery(fullQuery, occ.popup.policy)) {
      this.close();
      return;
    }
    const [trigStart] = rangeEdges(occ.trigger);
    const fullSpan = span(trigStart.pos, caret.pos, trigStart.root);
    if (hasComboboxVetoAt(this.view, fullSpan)) {
      this.close();
      return;
    }
    const nextMatch: ComboboxMatch = Object.freeze({
      composing: this.composing,
      query: fullQuery,
      range: fullSpan,
      trigger: occ.triggerText,
    });
    occurrenceOf.set(nextMatch, occ);
    if (!sameMatch(this.match, nextMatch)) {
      this.match = nextMatch;
      this.notifyPopup(occ.popup);
    }
    this.syncAria();
  }

  private close(): void {
    const prevPopup = this.occurrence?.popup ?? this.activePublishedPopup;
    this.occurrence = null;
    this.match = null;
    this.activeEmptyTrigger = false;
    this.restoreAria();
    if (prevPopup) this.notifyPopup(prevPopup);
  }

  private notifyPopup(popup: ComboboxPopup): void {
    if (this.activePublishedPopup && this.activePublishedPopup !== popup) {
      for (const fn of [...this.activePublishedPopup.listeners]) fn();
    }
    this.activePublishedPopup = this.occurrence ? popup : null;
    for (const fn of [...popup.listeners]) fn();
  }

  private setAria(attr: string, value: string): void {
    const entry = this.aria.get(attr);
    if (!entry) {
      this.aria.set(attr, {
        orig: this.element.getAttribute(attr),
        val: value,
      });
    } else {
      entry.val = value;
    }
    this.element.setAttribute(attr, value);
  }

  private clearAria(attr: string): void {
    const entry = this.aria.get(attr);
    if (!entry) return;
    if (entry.orig === null) this.element.removeAttribute(attr);
    else this.element.setAttribute(attr, entry.orig);
    this.aria.delete(attr);
  }

  private restoreAria(): void {
    for (const attr of [...this.aria.keys()]) {
      this.clearAria(attr);
    }
  }
}
