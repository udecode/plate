import { isComposingKeyEvent } from '../../dom/composing-key';
import {
  ariaKeyShortcuts,
  type HotkeyPlatform,
  isHotkey,
} from '../../dom/hotkeys';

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

const APPLE_SHORTCUT_GLYPHS: Readonly<Record<string, string>> = {
  Alt: '⌥',
  Control: '⌃',
  Enter: '↵',
  Meta: '⌘',
  Shift: '⇧',
};

const OPEN_OVERLAY_SELECTOR = [
  '[role="dialog"][data-state="open"]',
  '[role="alertdialog"][data-state="open"]',
  '[data-slot="dialog-content"]',
  '[role="menu"][data-state="open"]',
  '[role="menu"][data-enter]',
].join(', ');

const OVERLAY_ANCESTOR_SELECTOR = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  '[data-radix-popper-content-wrapper]',
].join(', ');

const EDITOR_ANCESTOR_SELECTOR = '[data-editor="true"], [data-editor-root]';
const LINK_SELECTOR = 'a[href]';

function asShortcutTarget(target: unknown): ShortcutTargetLike | null {
  if (!target || typeof target !== 'object') return null;
  return target;
}

function isInsideLinkNode(
  node: ShortcutSelectionNodeLike | null | undefined
): boolean {
  return Boolean(
    node?.closest?.(LINK_SELECTOR) ??
    node?.parentElement?.closest?.(LINK_SELECTOR)
  );
}

function resolveShortcutDocument(
  target: unknown,
  rootDocument?: ShortcutDocumentLike | null
): ShortcutDocumentLike | null {
  return (
    rootDocument ??
    asShortcutTarget(target)?.ownerDocument ??
    (typeof document !== 'undefined' ? document : null)
  );
}

const TEXT_INPUT_TYPES = new Set([
  'email',
  'number',
  'password',
  'search',
  'tel',
  'text',
  'url',
]);

export function isNativeTextControlTarget(target: unknown): boolean {
  const el = asShortcutTarget(target);
  if (!el) return false;
  const check = (node: ShortcutTargetLike | null | undefined): boolean => {
    if (!node) return false;
    const tag = node.tagName?.toUpperCase();
    if (tag === 'TEXTAREA') return true;
    if (tag === 'INPUT') {
      const rawType = (node as { readonly type?: unknown }).type;
      const type =
        typeof rawType === 'string' && rawType.length > 0
          ? rawType.toLowerCase()
          : 'text';
      return TEXT_INPUT_TYPES.has(type);
    }
    return false;
  };
  if (check(el)) return true;
  const closestControl = el.closest?.('input, textarea');
  return check(closestControl as ShortcutTargetLike | null | undefined);
}

/** Formats one or more hotkey strings into a human-readable shortcut label. */
export function formatShortcutLabel(
  keys: string | readonly string[],
  options?: {
    readonly platform?: HotkeyPlatform;
    readonly [key: string]: unknown;
  }
): string {
  const platform: HotkeyPlatform = options?.platform ?? 'other';
  const shortcuts = ariaKeyShortcuts(keys, { platform });
  if (!shortcuts) return '';
  const [combo] = shortcuts.split(' ');
  if (!combo) return '';
  return platform === 'apple'
    ? combo
        .split('+')
        .map((key) => APPLE_SHORTCUT_GLYPHS[key] ?? key)
        .join('')
    : combo.replace('Control', 'Ctrl');
}

/** Returns whether a DOM node or event target resides inside a Plate editor. */
export function isInsideEditor(node: unknown): boolean {
  if (!node || typeof node !== 'object') return false;
  const target = node as ShortcutTargetLike & ShortcutSelectionNodeLike;
  if (typeof target.closest === 'function') {
    return Boolean(
      target.closest('[data-editor="true"]') ||
      target.closest(EDITOR_ANCESTOR_SELECTOR)
    );
  }
  const parent = target.parentElement;
  if (parent && typeof parent.closest === 'function') {
    return Boolean(
      parent.closest('[data-editor="true"]') ||
      parent.closest(EDITOR_ANCESTOR_SELECTOR)
    );
  }
  return false;
}

/** Returns whether an event target is an input, textarea, select, or contenteditable element. */
export function isTypingTarget(target: unknown): boolean {
  const element = asShortcutTarget(target);
  if (!element) return false;
  const tag = element.tagName?.toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (element.isContentEditable === true) return true;
  if (typeof element.closest === 'function') {
    if (element.closest('input, textarea, select')) return true;
    const editable = element.closest('[contenteditable]');
    if (editable?.getAttribute?.('contenteditable') === 'true') return true;
  }
  return false;
}

/** Returns whether an event target accepts typed text input. */
export function isEditableTarget(target: unknown, _options?: unknown): boolean {
  return isTypingTarget(target);
}

/** Returns whether the active DOM selection lies inside a Plate editor. */
export function hasActiveEditorSelection(
  target?: unknown,
  rootDocument?: ShortcutDocumentLike | null
): boolean {
  if (target === undefined) {
    if (typeof document === 'undefined') return false;
    const sel = document.getSelection?.();
    return Boolean(sel && sel.rangeCount > 0 && isInsideEditor(sel.anchorNode));
  }
  if (!isInsideEditor(target)) return false;
  const sel = resolveShortcutDocument(target, rootDocument)?.getSelection?.();
  if (
    sel &&
    !sel.isCollapsed &&
    (typeof sel.toString !== 'function' || sel.toString().length > 0)
  ) {
    return true;
  }
  return (
    isInsideLinkNode(asShortcutTarget(target)) ||
    isInsideLinkNode(sel?.anchorNode) ||
    isInsideLinkNode(sel?.focusNode)
  );
}

/** Returns whether an open modal, dialog, or menu overlay blocks global shortcuts. */
export function hasOpenBlockingOverlay(
  target?: unknown,
  rootDocument?: Document | ShadowRoot | ShortcutDocumentLike | null
): boolean {
  const element = asShortcutTarget(target);
  if (element?.closest?.(OVERLAY_ANCESTOR_SELECTOR)) {
    return true;
  }
  const queryRoot = rootDocument ?? resolveShortcutDocument(target, undefined);
  return Boolean(queryRoot?.querySelector?.(OPEN_OVERLAY_SELECTOR));
}

/** Evaluates composition, scope, overlay, and selector guards for a shortcut event. */
export function shouldHandleShortcut(
  event: ShortcutEventLike,
  options: ShortcutGuardOptions = {}
): boolean {
  if (event.defaultPrevented || isComposingKeyEvent(event)) {
    return false;
  }
  if (
    options.blockedSelector &&
    asShortcutTarget(event.target)?.closest?.(options.blockedSelector)
  ) {
    return false;
  }
  if (
    !options.allowInDialog &&
    hasOpenBlockingOverlay(event.target, options.document)
  ) {
    return false;
  }
  const scope = options.scope ?? 'anywhere';
  if (scope === 'outside-editor' && isInsideEditor(event.target)) {
    return false;
  }
  if (
    scope === 'outside-editor-selection' &&
    hasActiveEditorSelection(event.target, options.document)
  ) {
    return false;
  }
  if (
    scope === 'non-typing' &&
    (isTypingTarget(event.target) || isInsideEditor(event.target))
  ) {
    return false;
  }
  if (scope === 'editor' && !isInsideEditor(event.target)) {
    return false;
  }
  return true;
}

/** Checks whether a keyboard event matches a hotkey string and passes shortcut guards. */
export function matchShortcut(
  keys: string | readonly string[],
  event: ShortcutEventLike,
  options: ShortcutGuardOptions = {}
): boolean {
  const matched = options.platform
    ? isHotkey(keys, { platform: options.platform }, event)
    : isHotkey(keys, event);
  if (!matched) return false;
  return shouldHandleShortcut(event, options);
}

export { matchShortcut as matchesShortcut };
