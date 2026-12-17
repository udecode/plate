import type React from 'react';
import { useCallback, useId, useMemo, useRef, useState } from 'react';

import type { Editor, Range, Transaction } from '../../../core';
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

/**
 * Autocomplete over ordinary editor text. The popup opens when the user types
 * `trigger` in this Editable and follows the text after it.
 */
export function useCombobox(options: UseComboboxOptions): UseComboboxReturn {
  const editor = useEditor();
  const listboxId = useId();
  const [match, setMatch] = useState<ComboboxMatch | null>(null);
  const popupStateRef = useRef<{
    activeOptionId: string | null;
    open: boolean;
  }>({ activeOptionId: null, open: true });

  const complete = useCallback(
    (expected: ComboboxMatch, callback: ComboboxCompletion): boolean => {
      let accepted = true;
      editor.update((tx) => {
        if (callback(tx) === false) {
          accepted = false;
        }
      });
      if (accepted) {
        setMatch((current) => (current === expected ? null : current));
      }
      return accepted;
    },
    [editor]
  );

  const dismiss = useCallback(() => {
    setMatch(null);
  }, []);

  const syncPopup = useCallback(
    (next: ComboboxPopupState) => {
      const prev = popupStateRef.current;
      const activeOptionId =
        next.activeOptionId === undefined
          ? prev.activeOptionId
          : next.activeOptionId;
      const open = next.open === undefined ? prev.open : next.open;
      popupStateRef.current = { activeOptionId, open };
      const host = options.editableRef.current;
      if (!host) return;
      if (open && match) {
        host.setAttribute('aria-expanded', 'true');
        host.setAttribute('aria-controls', listboxId);
        if (activeOptionId) {
          host.setAttribute('aria-activedescendant', activeOptionId);
        } else {
          host.removeAttribute('aria-activedescendant');
        }
      } else {
        host.removeAttribute('aria-expanded');
        host.removeAttribute('aria-controls');
        host.removeAttribute('aria-activedescendant');
      }
    },
    [listboxId, match, options.editableRef]
  );

  return useMemo(
    () => ({ complete, dismiss, listboxId, match, syncPopup }),
    [complete, dismiss, listboxId, match, syncPopup]
  );
}
