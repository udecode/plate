import type { ReactNode } from 'react';

import type { DecorationSlice } from './decoration-source';

/** An exact replacement in the observed text's UTF-16 before coordinates. */
export type ExternalTextChange = Readonly<{
  from: number;
  insert: string;
  to: number;
}>;

/** Directed UTF-16 offsets within one canonical Text. */
export type ExternalTextSelection = Readonly<{
  anchor: number;
  focus: number;
}>;

/** Only the focused view may install a native selection. */
export type ExternalTextSelectionState = ExternalTextSelection &
  Readonly<{ mode: 'model' | 'native' }>;

/** A keyed editor decoration clipped to this Text's offsets. */
export type ExternalTextDecoration = DecorationSlice;

/** Canonical state delivered to one mounted external text view. */
export type ExternalTextState<TConfig = undefined> = Readonly<{
  config: TConfig;
  decorations: readonly ExternalTextDecoration[];
  readOnly: boolean;
  selection: ExternalTextSelectionState | null;
  /** The canonical string reference; retain it without diffing whole strings. */
  text: string;
  /** Echo this observed version in actions; unrelated commits need no update. */
  version: number;
}>;

/** The only mutation bridge from an external view to its owning editor runtime.
 * Invoke actions from input and command handlers, never from adapter lifecycle
 * callbacks or `offsetAt`. When the runtime rejects a mutating action, a stale
 * action, or a read-only `composition('start')` outside those non-reentrant
 * callbacks, it synchronously delivers a canonical reset
 * (`update({ changes: null, state })`) before returning.
 */
export type ExternalTextActions = Readonly<{
  composition: (phase: 'end' | 'start') => void;
  deleteOut: (input: {
    baseVersion: number;
    direction: 'backward' | 'forward';
  }) => void;
  dispatch: (input: {
    baseVersion: number;
    changes: readonly ExternalTextChange[];
    intent: 'composition' | 'cut' | 'drop' | 'input' | 'paste';
    selection: ExternalTextSelection;
  }) => void;
  /** Delegate to installed editor history; adapters must disable local history. */
  history: (direction: 'redo' | 'undo') => boolean;
  navigateOut: (input: {
    baseVersion: number;
    direction: 'backward' | 'forward';
    extend?: boolean;
    /** The caret's goal client x for an ArrowUp or ArrowDown exit; omit it for other keys. */
    x?: number;
  }) => void;
  select: (input: {
    baseVersion: number;
    selection: ExternalTextSelection;
  }) => void;
  /**
   * Offer a keydown the view declined to the EditorContent's `onKeyDown`. Pass
   * the DOM event from its own listener, after every local handler passed on
   * it. The editor drops the key when something prevents its default or stops
   * its propagation before the editor root, and refuses keys a text input
   * uses natively, such as composing and modifier keys, typing, Enter without
   * Ctrl or Meta, Tab, navigation keys, deletion, select-all, clipboard, undo
   * and redo keys, and on Apple hosts Control with a letter, the quote key or
   * Enter. It also refuses every key while the editor or the element is
   * read-only, during an authored preview, or while any part of the selection
   * is outside this view's Text. When the view held focus as the key arrived,
   * focus follows the selection once React commits the handler's change. It
   * stays put when the handler unmounted the EditorContent, when the handler
   * moved focus out of the view or blurred it before returning while the view
   * stayed mounted, or when focus sits outside the view, other than on the
   * page body, once React has committed. When the view did not hold focus,
   * focus stays where it was.
   */
  yieldKey: (event: KeyboardEvent) => void;
}>;

/** Adapter-owned DOM and local resources for one mounted host. */
export type ExternalTextView<TConfig = undefined> = Readonly<{
  destroy: () => void;
  /** Install the delivered `state.selection`, then focus the local input. */
  focus: () => void;
  /**
   * The offset nearest client `x` on the view's first (`'start'`) or last
   * (`'end'`) visual line, in the delivered `state.text`; `null` when the view
   * cannot tell. The owning editor asks before a vertical arrow enters the
   * view and writes the selection itself. Read layout only: never dispatch an
   * action, change the view's text or selection, focus, scroll, or run work
   * the view deferred, such as a pending layout pass. Actions called during
   * the query are refused. Omitted, the caret enters at the first or last
   * offset.
   */
  offsetAt?: (input: { edge: 'end' | 'start'; x: number }) => number | null;
  /**
   * Reveal `selection` inside any view-owned scroll container without scrolling
   * outer document ancestors, and return the revealed range's viewport
   * `DOMRect` (or `null`/`void` to fall back to the host box). The owning
   * editor performs outer scrolling from that rect so outer `scrollMargin` and
   * `scrollMode` stay authoritative.
   */
  scrollIntoView?: (selection: ExternalTextSelection) => DOMRect | null | void;
  /** Apply patches and canonical state before returning without dispatching an action. */
  update: (input: {
    /** `null` resets from state.text; a list applies exact patches; [] acknowledges. */
    changes: readonly ExternalTextChange[] | null;
    state: ExternalTextState<TConfig>;
  }) => void;
}>;

/** Render one exact-one-Text block without a second model or history owner.
 * Lifecycle callbacks are synchronous notifications and must not mutate the
 * owning editor or reenter the mounted view.
 */
export type ExternalTextAdapter<TConfig = undefined> = Readonly<{
  mount: (context: {
    actions: ExternalTextActions;
    host: HTMLElement;
    state: ExternalTextState<TConfig>;
  }) => ExternalTextView<TConfig>;
}>;

/** Mount options inferred from the adapter; changing config does not remount it. */
export type ExternalTextOptions<TConfig = undefined> = Readonly<{
  adapter: ExternalTextAdapter<TConfig>;
  ariaLabel: string;
  /** Wrap native children when the block cannot mount an external view, such as in Suggesting mode, with pending authored changes, with multiple text leaves, or in static rendering. */
  fallback?: (children: ReactNode) => ReactNode;
}> &
  (undefined extends TConfig
    ? Readonly<{ config?: TConfig }>
    : Readonly<{ config: TConfig }>);
