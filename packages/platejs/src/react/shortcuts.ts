import { parsePairs } from '../core/plugin-utils';
import { FORM_CONTROL_TAGS, isComposingKeyEvent } from '../dom/composing-key';
import {
  ariaKeyShortcuts,
  type HotkeyPlatform,
  isHotkey,
  usesAppleDOMHotkeys,
} from '../dom/hotkeys';

export { isNativeTextControlTarget } from './dom-state';

/** Minimal document interface used by keyboard shortcut guards. */
export interface ShortcutDocumentLike {
  readonly activeElement?: unknown;
  readonly getSelection?: () => ShortcutSelectionLike | null;
  readonly querySelector?: (selector: string) => any;
}
/** Minimal keyboard event interface evaluated by shortcut matching helpers. */
export interface ShortcutEventLike {
  readonly altKey?: boolean;
  readonly code?: string;
  readonly ctrlKey?: boolean;
  readonly defaultPrevented?: boolean;
  readonly isComposing?: boolean;
  readonly key: string;
  readonly keyCode?: number;
  readonly metaKey?: boolean;
  readonly nativeEvent?: {
    readonly isComposing?: boolean;
    readonly keyCode?: number;
  };
  readonly shiftKey?: boolean;
  readonly target?: unknown;
  readonly view?:
    | { readonly document?: ShortcutDocumentLike | null }
    | Window
    | null;
}
/** Context scope governing where a keyboard shortcut is permitted to fire. */
export type ShortcutScope =
  | 'anywhere'
  | 'document'
  | 'editor'
  | 'global'
  | 'non-typing'
  | 'outside-editor'
  | 'outside-editor-selection';
/** Minimal DOM node interface inspected when checking selection placement for shortcuts. */
export interface ShortcutSelectionNodeLike {
  readonly closest?: (selector: string) => unknown;
  readonly nodeType?: number;
  readonly parentElement?: ShortcutTargetLike | null;
}
/** Minimal DOM selection interface inspected by shortcut guard helpers. */
export interface ShortcutSelectionLike {
  readonly anchorNode?: ShortcutSelectionNodeLike | null;
  readonly focusNode?: ShortcutSelectionNodeLike | null;
  readonly isCollapsed?: boolean;
  readonly toString?: () => string;
}
/** Minimal DOM event target interface inspected by shortcut guard helpers. */
export interface ShortcutTargetLike {
  readonly closest?: (selector: string) => any;
  readonly getAttribute?: (name: string) => string | null;
  readonly isContentEditable?: boolean;
  readonly ownerDocument?: ShortcutDocumentLike | null;
  readonly tagName?: string;
}
/** Options configuring scope, dialog allowance, blocked selectors, and platform for shortcuts. */
export interface ShortcutGuardOptions {
  readonly allowInDialog?: boolean;
  readonly blockedSelector?: string;
  readonly document?: ShortcutDocumentLike | null;
  readonly platform?: HotkeyPlatform;
  readonly scope?: ShortcutScope;
  readonly [key: string]: unknown;
}

const APPLE_GLYPHS =
  /*#__PURE__*/
  parsePairs(
    'Alt:⌥ ArrowDown:↓ ArrowLeft:← ArrowRight:→ ArrowUp:↑ Backspace:⌫ Control:⌃ Delete:⌦ Enter:↵ Escape:⎋ Meta:⌘ Shift:⇧ Tab:⇥'
  );
const OPEN_OVERLAY_SEL =
  '[role="dialog"][data-state="open"],[role="alertdialog"][data-state="open"],[data-slot="dialog-content"],[role="menu"][data-state="open"],[role="menu"][data-enter]';
const OVERLAY_ANCESTOR_SEL =
  '[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"],[data-radix-popper-content-wrapper]';

const asTarget = (t: unknown): ShortcutTargetLike | null =>
  t && typeof t === 'object' ? t : null;
const inLink = (n: ShortcutSelectionNodeLike | null | undefined) =>
  Boolean(n?.closest?.('a[href]') ?? n?.parentElement?.closest?.('a[href]'));
const resolveDoc = (t: unknown, doc?: ShortcutDocumentLike | null) =>
  doc ??
  asTarget(t)?.ownerDocument ??
  (typeof document !== 'undefined' ? document : null);

/** Formats one or more hotkey strings into a human-readable shortcut label. */
export function formatShortcutLabel(
  keys: string | readonly string[],
  options?: {
    readonly platform?: HotkeyPlatform;
    readonly [key: string]: unknown;
  }
): string {
  const platform: HotkeyPlatform =
    options?.platform ?? (usesAppleDOMHotkeys() ? 'apple' : 'other');
  const combo = (ariaKeyShortcuts(keys, { platform }) ?? '').split(' ')[0];
  if (!combo) return '';
  return platform === 'apple'
    ? combo
        .split('+')
        .map((k) => APPLE_GLYPHS[k] ?? k)
        .join('')
    : combo.replace('Control', 'Ctrl');
}

/** Returns whether a DOM node or event target resides inside a Plate editor. */
export function isInsideEditor(node: unknown): boolean {
  const t =
    node && typeof node === 'object'
      ? (node as ShortcutSelectionNodeLike & ShortcutTargetLike)
      : null;
  const host = typeof t?.closest === 'function' ? t : t?.parentElement;
  return Boolean(host?.closest?.('[data-editor="true"],[data-editor-root]'));
}

/** Returns whether an event target is an input, textarea, select, or contenteditable element. */
export function isTypingTarget(target: unknown): boolean {
  const el = asTarget(target);
  return Boolean(
    el &&
    (FORM_CONTROL_TAGS.has(el.tagName?.toUpperCase() ?? '') ||
      el.isContentEditable === true ||
      el.closest?.('input, textarea, select') ||
      el.closest?.('[contenteditable]')?.getAttribute?.('contenteditable') ===
        'true')
  );
}

/** Returns whether an event target accepts typed text input. */
export const isEditableTarget = (
  target: unknown,
  _options?: unknown
): boolean => isTypingTarget(target);

/** Returns whether the active DOM selection lies inside a Plate editor. */
export function hasActiveEditorSelection(
  target?: unknown,
  rootDocument?: ShortcutDocumentLike | null
): boolean {
  if (target === undefined) {
    const sel =
      typeof document !== 'undefined' ? document.getSelection?.() : null;
    return Boolean(sel?.rangeCount && isInsideEditor(sel.anchorNode));
  }
  if (!isInsideEditor(target)) return false;
  const sel = resolveDoc(target, rootDocument)?.getSelection?.();
  return (
    Boolean(
      sel &&
      !sel.isCollapsed &&
      (typeof sel.toString !== 'function' || sel.toString().length > 0)
    ) ||
    inLink(asTarget(target)) ||
    inLink(sel?.anchorNode) ||
    inLink(sel?.focusNode)
  );
}

/** Returns whether an open modal, dialog, or menu overlay blocks global shortcuts. */
export const hasOpenBlockingOverlay = (
  target?: unknown,
  rootDocument?: Document | ShadowRoot | ShortcutDocumentLike | null
): boolean =>
  Boolean(
    asTarget(target)?.closest?.(OVERLAY_ANCESTOR_SEL) ||
    (rootDocument ?? resolveDoc(target))?.querySelector?.(OPEN_OVERLAY_SEL)
  );

/** Evaluates composition, scope, overlay, and selector guards for a shortcut event. */
export function shouldHandleShortcut(
  event: ShortcutEventLike,
  options: ShortcutGuardOptions = {}
): boolean {
  if (
    event.defaultPrevented ||
    isComposingKeyEvent(event) ||
    (options.blockedSelector &&
      asTarget(event.target)?.closest?.(options.blockedSelector)) ||
    (!options.allowInDialog &&
      hasOpenBlockingOverlay(event.target, options.document))
  ) {
    return false;
  }
  const s = options.scope ?? 'anywhere';
  if (s === 'outside-editor') return !isInsideEditor(event.target);
  if (s === 'outside-editor-selection') {
    return !hasActiveEditorSelection(event.target, options.document);
  }
  if (s === 'non-typing') {
    return !isTypingTarget(event.target) && !isInsideEditor(event.target);
  }
  return s === 'editor' ? isInsideEditor(event.target) : true;
}

/** Checks whether a keyboard event matches a hotkey string and passes shortcut guards. */
export const matchShortcut = (
  keys: string | readonly string[],
  event: ShortcutEventLike,
  options: ShortcutGuardOptions = {}
): boolean =>
  (options.platform
    ? isHotkey(keys, { platform: options.platform }, event)
    : isHotkey(keys, event)) && shouldHandleShortcut(event, options);
