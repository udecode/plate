import type React from 'react';
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';

import type { Editor } from '../../../core';
import { useEditor } from '../../../react/controller';
import {
  type ComboboxPolicy,
  DEFAULT_MAX_QUERY_LENGTH,
  DEFAULT_PREVIOUS_CHAR_PATTERN,
  normalizeTriggers,
  sameStringList,
} from './matcher.internal';
import {
  type ActiveComboboxState,
  type ComboboxCompletion,
  type ComboboxMatch,
  type ComboboxOwner,
  type ComboboxPopup,
  getOrCreateOwner,
  type OpenComboboxTriggerOptions,
  resolveOwnerForEditor,
} from './owner.internal';

export type {
  ActiveComboboxState,
  ComboboxCompletion,
  ComboboxMatch,
  OpenComboboxTriggerOptions,
};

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

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

/**
 * Returns the active combobox popup state for `editor`, or `null` when no
 * combobox trigger match is active.
 */
export function getActiveCombobox(editor: Editor): ActiveComboboxState | null {
  return resolveOwnerForEditor(editor)?.getActiveState() ?? null;
}

/**
 * Focuses `editor`, inserts `trigger` at the caret (or document end when
 * unselected) unless `options.insertTrigger` is `false`, and opens any matching
 * combobox popup synchronously through `ComboboxOwner`. Respects focus,
 * `triggerPreviousCharPattern`, code and readOnly vetoes, `triggerQuery`, and
 * IME composition state. Returns `true` when a combobox popup opened.
 */
export function openComboboxTrigger(
  editor: Editor,
  trigger: string,
  options?: OpenComboboxTriggerOptions
): boolean {
  return resolveOwnerForEditor(editor)?.openTrigger(trigger, options) ?? false;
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
      listeners: new Set(),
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
    const next = getOrCreateOwner(view, el);
    const unmount = next.mount(popup);
    ownerRef.current = next;
    if (next.getMatch(popup) !== null) {
      for (const fn of popup.listeners) fn();
    }
    return () => {
      const hadMatch = ownerRef.current?.getMatch(popup) !== null;
      unmount();
      ownerRef.current = null;
      if (hadMatch) {
        for (const fn of popup.listeners) fn();
      }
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
      (listener: () => void) => {
        popup.listeners.add(listener);
        return () => {
          popup.listeners.delete(listener);
        };
      },
      [popup]
    ),
    () => ownerRef.current?.getMatch(popup) ?? null,
    () => null
  );
  const complete = useCallback(
    (expected: ComboboxMatch, callback: ComboboxCompletion) =>
      ownerRef.current?.complete(popup, expected, callback) ?? false,
    [popup]
  );
  const dismiss = useCallback(() => ownerRef.current?.dismiss(popup), [popup]);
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
