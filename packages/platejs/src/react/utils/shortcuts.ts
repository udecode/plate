import {
  ariaKeyShortcuts,
  closestShadowAware,
  type ComposingKeyEventLike,
  type HotkeyPlatform,
  type HotkeySpec,
  isComposingKeyEvent,
  isHotkey,
} from '../../dom';

/** Where an app-level keyboard shortcut is permitted to fire relative to editors and inputs. */
export type ShortcutScope =
  | 'anywhere'
  | 'non-typing'
  | 'outside-editor'
  | 'outside-editor-selection';

/** Structural DOM element subset inspected by shortcut guards. */
export type ShortcutTargetLike = {
  closest?: (selector: string) => ShortcutTargetLike | null;
  getAttribute?: (name: string) => string | null;
  ownerDocument?: ShortcutDocumentLike | null;
};

/** Structural DOM selection endpoint node inspected by shortcut guards. */
export type ShortcutSelectionNodeLike = {
  closest?: (selector: string) => unknown;
  parentElement?: { closest?: (selector: string) => unknown } | null;
};

/** Structural DOM selection subset inspected by `hasActiveEditorSelection`. */
export type ShortcutSelectionLike = {
  anchorNode: ShortcutSelectionNodeLike | null;
  focusNode: ShortcutSelectionNodeLike | null;
  isCollapsed: boolean;
  toString: () => string;
};

/** Structural DOM document subset inspected by shortcut overlay and selection guards. */
export type ShortcutDocumentLike = {
  getSelection?: () => ShortcutSelectionLike | null;
  querySelector?: (selector: string) => unknown;
};

/** Structural keyboard event subset (native or React) accepted by `shouldHandleShortcut` and `matchShortcut`. */
export type ShortcutEventLike = Pick<
  KeyboardEvent,
  | 'altKey'
  | 'code'
  | 'ctrlKey'
  | 'defaultPrevented'
  | 'key'
  | 'keyCode'
  | 'metaKey'
  | 'shiftKey'
> & {
  readonly isComposing?: boolean;
  readonly nativeEvent?: ComposingKeyEventLike['nativeEvent'];
  target: EventTarget | ShortcutTargetLike | null;
  view?: { readonly document?: ShortcutDocumentLike | null } | Window | null;
};

/** Options controlling when a keyboard shortcut should fire. */
export type ShortcutGuardOptions = {
  allowInDialog?: boolean;
  /** Optional CSS selector whose ancestors block the shortcut (for example a nested widget boundary). */
  blockedSelector?: string;
  document?: ShortcutDocumentLike | null;
  platform?: HotkeyPlatform;
  scope?: ShortcutScope;
};

const APPLE_MODIFIER_GLYPHS: Record<string, string> = {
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

const LINK_SELECTOR = 'a[href]';

const asTargetLike = (
  target: EventTarget | ShortcutTargetLike | null
): ShortcutTargetLike | null => {
  if (!target || typeof target !== 'object') return null;

  return 'closest' in target ? target : null;
};

const isInsideLink = (node: ShortcutSelectionNodeLike | null | undefined) =>
  Boolean(
    node?.closest?.(LINK_SELECTOR) ??
    node?.parentElement?.closest?.(LINK_SELECTOR)
  );

const resolveDocument = (
  target: EventTarget | ShortcutTargetLike | null,
  rootDocument?: ShortcutDocumentLike | null
): ShortcutDocumentLike | null =>
  rootDocument ??
  asTargetLike(target)?.ownerDocument ??
  (typeof document !== 'undefined' ? document : null);

/** Formats the primary chord of a `HotkeySpec` as a human-readable platform shortcut label. */
export const formatShortcutLabel = (
  keys: HotkeySpec,
  options?: { platform?: HotkeyPlatform }
): string => {
  const platform = options?.platform ?? 'other';
  const shortcuts = ariaKeyShortcuts(keys, { platform });

  if (!shortcuts) return '';

  const [combo] = shortcuts.split(' ');

  if (!combo) return '';

  return platform === 'apple'
    ? combo
        .split('+')
        .map((key) => APPLE_MODIFIER_GLYPHS[key] ?? key)
        .join('')
    : combo.replace('Control', 'Ctrl');
};

/** Returns true when `target` is inside a mounted editor root. */
export const isInsideEditor = (
  target: EventTarget | ShortcutTargetLike | null
): boolean => Boolean(asTargetLike(target)?.closest?.('[data-editor="true"]'));

/** Returns true when `target` sits inside a native text input or `contenteditable="true"` host. */
export const isTypingTarget = (
  target: EventTarget | ShortcutTargetLike | null
): boolean => {
  const element = asTargetLike(target);

  if (!element?.closest) return false;
  if (element.closest('input, textarea, select')) return true;

  const editable = element.closest('[contenteditable]');

  return editable?.getAttribute?.('contenteditable') === 'true';
};

/** Returns true when the event target is inside an editor with a non-collapsed text selection or a caret inside a link. */
export const hasActiveEditorSelection = (
  target: EventTarget | ShortcutTargetLike | null,
  rootDocument?: ShortcutDocumentLike | null
): boolean => {
  if (!isInsideEditor(target)) return false;

  const selection = resolveDocument(target, rootDocument)?.getSelection?.();

  if (selection && !selection.isCollapsed && selection.toString().length > 0) {
    return true;
  }

  return (
    isInsideLink(asTargetLike(target)) ||
    isInsideLink(selection?.anchorNode) ||
    isInsideLink(selection?.focusNode)
  );
};

/** Returns true when focus is inside an overlay or the document has an open modal dialog or menu. */
export const hasOpenBlockingOverlay = (
  target: EventTarget | ShortcutTargetLike | null,
  rootDocument?: ShortcutDocumentLike | null
): boolean => {
  const element = asTargetLike(target);

  if (
    element !== null &&
    typeof element === 'object' &&
    'nodeType' in element &&
    (element as { nodeType?: unknown }).nodeType === 1
      ? closestShadowAware(
          element as unknown as Element,
          OVERLAY_ANCESTOR_SELECTOR
        )
      : element?.closest?.(OVERLAY_ANCESTOR_SELECTOR)
  ) {
    return true;
  }

  return Boolean(
    resolveDocument(target, rootDocument)?.querySelector?.(
      OPEN_OVERLAY_SELECTOR
    )
  );
};

/** Checks IME composition, overlay, boundary, and scope guards before running an app shortcut. */
export const shouldHandleShortcut = (
  event: ShortcutEventLike,
  options: ShortcutGuardOptions = {}
): boolean => {
  if (event.defaultPrevented || isComposingKeyEvent(event)) {
    return false;
  }

  if (
    options.blockedSelector &&
    asTargetLike(event.target)?.closest?.(options.blockedSelector)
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

  return true;
};

/** Matches a `HotkeySpec` against `event` and applies `shouldHandleShortcut` guards. */
export const matchShortcut = (
  keys: HotkeySpec,
  event: ShortcutEventLike,
  options: ShortcutGuardOptions = {}
): boolean => {
  const matched = options.platform
    ? isHotkey(keys, { platform: options.platform }, event)
    : isHotkey(keys, event);

  if (!matched) return false;

  return shouldHandleShortcut(event, options);
};
