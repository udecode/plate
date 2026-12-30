import { normalizeShortcutCombo } from 'platejs';
import {
  ariaKeyShortcuts,
  type HotkeyPlatform,
  resolveWindow,
  usesAppleDOMHotkeys,
} from 'platejs/dom';
import { useOptionalEditor } from 'platejs/react';
import type * as React from 'react';

import { useMounted } from '@/registry/hooks/use-mounted';

export type HotkeySpec = string | readonly string[];

/** One spec for every platform, or one per platform, such as redo's. */
export type ShortcutKeys =
  | HotkeySpec
  | Readonly<{ apple: HotkeySpec; other: HotkeySpec }>;

export type Shortcut = {
  /** Every chord, for `aria-keyshortcuts`. */
  ariaKeyShortcuts: string;
  /** The first chord, as this platform prints it. */
  label: string;
};

const APPLE_SYMBOLS: Readonly<Record<string, string>> = {
  alt: '⌥',
  arrowdown: '↓',
  arrowleft: '←',
  arrowright: '→',
  arrowup: '↑',
  backspace: '⌫',
  ctrl: '⌃',
  delete: '⌦',
  enter: '↵',
  escape: 'Esc',
  meta: '⌘',
  mod: '⌘',
  shift: '⇧',
  space: 'Space',
  tab: '⇥',
};

const STANDARD_LABELS: Readonly<Record<string, string>> = {
  alt: 'Alt',
  arrowdown: 'Down',
  arrowleft: 'Left',
  arrowright: 'Right',
  arrowup: 'Up',
  backspace: 'Backspace',
  ctrl: 'Ctrl',
  delete: 'Del',
  enter: 'Enter',
  escape: 'Esc',
  meta: 'Meta',
  mod: 'Ctrl',
  shift: 'Shift',
  space: 'Space',
  tab: 'Tab',
};

export function formatShortcutLabel(
  keys: HotkeySpec,
  options?: { platform?: HotkeyPlatform }
): string {
  const first = Array.isArray(keys) ? keys[0] : keys;
  if (!first) return '';
  const isApple = options?.platform === 'apple';
  const normalized = normalizeShortcutCombo(first);
  const parts = normalized.split(/\+(?=.)/);
  const map = isApple ? APPLE_SYMBOLS : STANDARD_LABELS;
  const formatted = parts.map(
    (part) =>
      map[part] ??
      (part.length === 1
        ? part.toUpperCase()
        : part[0].toUpperCase() + part.slice(1))
  );
  return isApple ? formatted.join('') : formatted.join('+');
}

/**
 * Returns a formatter for hotkeys on the current platform. The platform is
 * unknown on the server, so it formats nothing until mounted.
 */
export function useFormatShortcut() {
  const editor = useOptionalEditor();
  const mounted = useMounted();

  return (keys?: ShortcutKeys): Shortcut | undefined => {
    if (!keys || !mounted) return undefined;

    const win =
      (editor ? resolveWindow(editor) : undefined) ??
      (typeof window === 'undefined' ? undefined : window);

    if (!win) return undefined;

    const isApple = usesAppleDOMHotkeys(win);
    const platform: HotkeyPlatform = isApple ? 'apple' : 'standard';
    const spec =
      typeof keys === 'object' && 'apple' in keys
        ? isApple
          ? keys.apple
          : keys.other
        : keys;
    const shortcuts = ariaKeyShortcuts(spec, { platform });

    if (!shortcuts) return undefined;

    return {
      ariaKeyShortcuts: shortcuts,
      label: formatShortcutLabel(spec, { platform }),
    };
  };
}

/** Adds `aria-keyshortcuts` and the shortcut to a toolbar button's tooltip. */
export function useShortcutProps(
  {
    'aria-label': ariaLabel,
    tooltip,
  }: { 'aria-label'?: string; tooltip?: React.ReactNode },
  keys?: ShortcutKeys
) {
  const shortcut = useFormatShortcut()(keys);

  if (!shortcut) return {};
  if (!tooltip) return { 'aria-keyshortcuts': shortcut.ariaKeyShortcuts };
  if (typeof tooltip !== 'string') {
    return {
      'aria-keyshortcuts': shortcut.ariaKeyShortcuts,
      tooltip: (
        <>
          {tooltip} ({shortcut.label})
        </>
      ),
    };
  }

  return {
    'aria-keyshortcuts': shortcut.ariaKeyShortcuts,
    'aria-label': ariaLabel ?? tooltip,
    tooltip: `${tooltip} (${shortcut.label})`,
  };
}
