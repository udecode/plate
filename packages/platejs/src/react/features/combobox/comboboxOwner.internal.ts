import type React from 'react';

import { type PluginTransaction, PointApi } from '../../../core';
import {
  type Anchor,
  hasNonWritableAt,
  type Range,
  RangeApi,
  subscribeEditorViewState,
} from '../../../facade';
import { hasInputRuleVetoAt } from '../../../lib/plugins/input-rules/inputRuleVeto.internal';
import { isComposingKeyEvent } from '../../core';
import type { Editor } from '../../editor';
import { claimEditableKeyDown } from '../../utils/editableKeyDown.internal';
import {
  type ComboboxPolicy,
  findTypedTrigger,
  isAdjacentTextBoundary,
  isComboboxQuery,
  readComboboxQuery,
  type TypedInsertion,
} from './combobox.internal';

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
export type ComboboxCompletion = (tx: PluginTransaction) => boolean | void;

export type ComboboxPopup = Readonly<{
  activeOptionId: string | null;
  listboxId: string;
  onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => boolean;
  open: boolean;
  policy: ComboboxPolicy;
}>;

type Occurrence = {
  typedExtent: Anchor<Range>;
  readonly popup: ComboboxPopup;
  readonly trigger: Anchor<Range>;
  readonly triggerText: string;
};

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
// `input` follows each preedit DOM update; `compositionupdate` alone can precede it.
const PREVIEW_EVENTS = ['compositionupdate', 'input'] as const;
const refused = new Error('combobox completion refused');
const owners = new WeakMap<Element, ComboboxOwner>();
// Equal text in a later occurrence must not complete a match offered by an earlier one.
const occurrenceOf = new WeakMap<ComboboxMatch, Occurrence>();

const isThenable = (value: unknown) =>
  typeof (value as PromiseLike<unknown> | null)?.then === 'function';

const getDeepActiveElement = (doc: Document) => {
  let active = doc.activeElement;

  while (active?.shadowRoot?.activeElement) {
    active = active.shadowRoot.activeElement;
  }

  return active;
};

const getShadowRoots = (
  node: Node,
  view: (Window & typeof globalThis) | null
) => {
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
};

const sameOffer = (a: ComboboxMatch, b: ComboboxMatch) =>
  a.query === b.query && a.trigger === b.trigger;

const sameMatch = (a: ComboboxMatch | null, b: ComboboxMatch) =>
  a !== null &&
  sameOffer(a, b) &&
  a.composing === b.composing &&
  RangeApi.equals(a.range, b.range);

class ComboboxOwner {
  private readonly replaced = new Map<string, string | null>();
  private readonly written = new Map<string, string | null>();
  private readonly listeners = new Set<() => void>();
  private readonly popupListeners = new Map<ComboboxPopup, Set<() => void>>();
  private activePublishedPopup: ComboboxPopup | null = null;
  private match: ComboboxMatch | null = null;
  private occurrence: Occurrence | null = null;
  private readonly popups: ComboboxPopup[] = [];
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
  ) {
    const { match, occurrence } = this;

    if (
      occurrence?.popup !== popup ||
      occurrenceOf.get(expected) !== occurrence ||
      !match ||
      !sameOffer(match, expected)
    ) {
      return false;
    }
    if (
      !this.view.api.react.settleInput() ||
      this.view.api.react.isComposing()
    ) {
      return false;
    }

    const { policy } = popup;

    try {
      this.view.update({ history: 'new-batch' }, (tx) => {
        const trigger = occurrence.trigger.resolve(this.view);
        const typedExtent = occurrence.typedExtent.resolve(this.view);
        const selection = tx.selection();

        if (
          !trigger ||
          !typedExtent ||
          !selection ||
          !RangeApi.isCollapsed(selection) ||
          !this.isEditable() ||
          hasNonWritableAt(this.view, {
            anchor: RangeApi.start(trigger),
            focus: selection.focus,
          }) ||
          hasInputRuleVetoAt(this.view, tx, {
            anchor: RangeApi.start(trigger),
            focus: selection.focus,
          }) ||
          readComboboxQuery(
            tx,
            {
              caret: selection.focus,
              typedExtentEnd: RangeApi.end(typedExtent),
              trigger,
              triggerText: occurrence.triggerText,
            },
            policy
          ) !== expected.query
        ) {
          throw refused;
        }

        const start = RangeApi.start(trigger);

        tx.text.delete({ at: { anchor: start, focus: selection.focus } });
        tx.selection.set(start);

        const result: unknown = callback(tx);

        if (result === false) throw refused;
        if (isThenable(result)) {
          throw new TypeError('A combobox completion must be synchronous.');
        }
      });
    } catch (error) {
      if (error === refused) return false;

      throw error;
    }

    this.close();

    return true;
  }

  dismiss(popup: ComboboxPopup) {
    if (this.occurrence?.popup === popup) this.close();
  }

  getMatch = (popup: ComboboxPopup) =>
    this.occurrence?.popup === popup ? this.match : null;

  mount(popup: ComboboxPopup) {
    this.popups.push(popup);
    if (this.popups.length === 1) this.start();

    return () => {
      this.popups.splice(this.popups.indexOf(popup), 1);
      if (this.occurrence?.popup === popup) this.close();
      if (this.popups.length > 0) return;

      this.stop?.();
      this.stop = null;
      if (owners.get(this.element) === this) owners.delete(this.element);
    };
  }

  subscribe = (listener: () => void, popup?: ComboboxPopup) => {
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

  syncAria() {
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
      if (this.element.getAttribute(name) === this.written.get(name)) {
        this.write(name, original);
      }

      this.replaced.delete(name);
      this.written.delete(name);
    }
    for (const [name, value] of Object.entries(next)) {
      const current = this.element.getAttribute(name);

      // A value the app wrote after the owner's last write replaces the one to restore.
      if (!this.replaced.has(name) || current !== this.written.get(name)) {
        this.replaced.set(name, current);
      }

      this.write(name, value);
      this.written.set(name, value);
    }
  }

  private close() {
    if (!this.occurrence) return;

    this.occurrence.trigger.release();
    this.occurrence.typedExtent.release();
    this.occurrence = null;
    this.match = null;
    this.publish();
  }

  private isAnotherEditorFocused() {
    const active = getDeepActiveElement(this.element.ownerDocument);

    return (
      !!active?.closest('[data-editor="true"]') &&
      !this.element.contains(active)
    );
  }

  private isEditable() {
    return (
      this.element.isConnected &&
      !this.view.read.view.isReadOnly() &&
      this.view.api.dom.root() === this.element
    );
  }

  private write(name: string, value: string | null) {
    if (value === null) this.element.removeAttribute(name);
    else if (this.element.getAttribute(name) !== value) {
      this.element.setAttribute(name, value);
    }
  }

  private onTyped(range: Range, text: string) {
    const insertion: TypedInsertion = {
      caret: RangeApi.end(range),
      length: text.length,
    };

    if (
      this.view.api.react.isFocused() &&
      this.isEditable() &&
      !hasNonWritableAt(this.view, range)
    ) {
      let latest: { popup: ComboboxPopup; trigger: Range } | null = null;

      for (const popup of this.popups) {
        const { policy } = popup;
        const trigger = findTypedTrigger(this.view.read, insertion, policy);

        if (
          trigger &&
          (!latest ||
            PointApi.isAfter(
              RangeApi.start(trigger),
              RangeApi.start(latest.trigger)
            )) &&
          !hasInputRuleVetoAt(this.view, this.view.read, {
            anchor: RangeApi.start(trigger),
            focus: insertion.caret,
          }) &&
          (!policy.triggerQuery || policy.triggerQuery(this.view))
        ) {
          latest = { popup, trigger };
        }
      }

      if (latest) {
        const { popup, trigger } = latest;

        this.occurrence?.trigger.release();
        this.occurrence?.typedExtent.release();
        this.occurrence = {
          typedExtent: this.view.anchor(
            { anchor: RangeApi.start(trigger), focus: insertion.caret },
            { association: 'outward', deletion: 'nearest' }
          ),
          popup,
          trigger: this.view.anchor(trigger, { deletion: 'drop' }),
          triggerText: this.view.read.text.string(trigger),
        };
        this.match = null;
      } else if (this.occurrence) {
        const { occurrence } = this;
        const trigger = occurrence.trigger.resolve(this.view);
        const typedExtent = occurrence.typedExtent.resolve(this.view);
        const insertStart = RangeApi.start(range);
        const insertEnd = RangeApi.end(range);

        if (
          trigger &&
          typedExtent &&
          PointApi.isAfter(insertEnd, RangeApi.end(typedExtent)) &&
          isAdjacentTextBoundary(
            this.view.read,
            RangeApi.end(typedExtent),
            insertStart
          )
        ) {
          occurrence.typedExtent.release();
          occurrence.typedExtent = this.view.anchor(
            { anchor: RangeApi.start(trigger), focus: insertEnd },
            { association: 'outward', deletion: 'nearest' }
          );
        }
      }
    }
  }

  private onKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const popup = this.match ? this.occurrence?.popup : undefined;

    if (
      !popup?.open ||
      !POPUP_KEYS.has(event.key) ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      isComposingKeyEvent(event, this.view)
    ) {
      return false;
    }
    if (popup.onKeyDown(event)) return true;
    if (event.key !== 'Escape') return false;

    this.close();

    return true;
  }

  private publish() {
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

  private read(): ComboboxMatch | null {
    const { occurrence } = this;

    if (!occurrence) return null;

    const trigger = occurrence.trigger.resolve(this.view);
    const typedExtent = occurrence.typedExtent.resolve(this.view);
    const selection = this.view.read.selection();
    const { policy } = occurrence.popup;

    if (
      !trigger ||
      !typedExtent ||
      !policy ||
      !selection ||
      !RangeApi.isCollapsed(selection) ||
      !this.isEditable() ||
      this.isAnotherEditorFocused() ||
      hasNonWritableAt(this.view, {
        anchor: RangeApi.start(trigger),
        focus: selection.focus,
      }) ||
      hasInputRuleVetoAt(this.view, this.view.read, {
        anchor: RangeApi.start(trigger),
        focus: selection.focus,
      })
    ) {
      return null;
    }

    const composing = this.view.api.react.isComposing();
    const query = readComboboxQuery(
      this.view.read,
      {
        caret: selection.focus,
        typedExtentEnd: RangeApi.end(typedExtent),
        trigger,
        triggerText: occurrence.triggerText,
      },
      policy
    );

    if (query === null) {
      const { match } = this;

      return composing && match !== null
        ? this.offer(occurrence, { ...match, composing })
        : null;
    }

    const preview = composing
      ? this.view.api.dom.textToCaret(RangeApi.end(trigger))
      : null;

    return this.offer(occurrence, {
      composing,
      query:
        preview !== null && isComboboxQuery(preview, policy) ? preview : query,
      range: { anchor: RangeApi.start(trigger), focus: selection.focus },
      trigger: occurrence.triggerText,
    });
  }

  private offer(occurrence: Occurrence, match: ComboboxMatch) {
    occurrenceOf.set(match, occurrence);

    return match;
  }

  refresh() {
    const next = this.read();

    if (!next) {
      this.close();

      return;
    }
    if (sameMatch(this.match, next)) return;

    this.match = next;
    this.publish();
  }

  private start() {
    const refresh = () => this.refresh();
    // Subscribed before the commit refresh, so a typed trigger replaces the
    // open occurrence before the popup state publishes once.
    const unsubscribeTyped = this.view.api.react.subscribeTypedText(
      ({ editable, range, text }) => {
        if (editable === this.element) this.onTyped(range, text);
      }
    );
    const unsubscribeCommit = this.view.subscribeCommit(refresh);
    const unsubscribeView = subscribeEditorViewState(this.view, refresh);
    const releaseKeys = claimEditableKeyDown(this.element, (event) =>
      this.onKeyDown(event)
    );

    const { ownerDocument } = this.element;
    const shadowRoots = getShadowRoots(this.element, ownerDocument.defaultView);
    const refreshPreview = () => {
      if (this.occurrence && this.view.api.react.isComposing()) {
        this.refresh();
      }
    };

    for (const type of PREVIEW_EVENTS) {
      this.element.addEventListener(type, refreshPreview);
    }
    ownerDocument.addEventListener('focusin', refresh);
    for (const shadowRoot of shadowRoots) {
      shadowRoot.addEventListener('focusin', refresh);
    }

    this.stop = () => {
      unsubscribeCommit();
      unsubscribeTyped();
      unsubscribeView();
      releaseKeys();
      for (const type of PREVIEW_EVENTS) {
        this.element.removeEventListener(type, refreshPreview);
      }
      ownerDocument.removeEventListener('focusin', refresh);
      for (const shadowRoot of shadowRoots) {
        shadowRoot.removeEventListener('focusin', refresh);
      }
      this.close();
    };
  }
}

export const getComboboxOwner = (view: Editor, element: HTMLElement) => {
  let owner = owners.get(element);

  if (!owner) {
    owner = new ComboboxOwner(view, element);
    owners.set(element, owner);
  }

  return owner;
};

export type { ComboboxOwner };
