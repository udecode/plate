import {
  ariaKeyShortcuts,
  type HotkeySpec,
  usesAppleDOMHotkeys,
} from 'platejs/dom';
import { useOptionalEditor } from 'platejs/react';
import type * as React from 'react';

import { useMounted } from '@/registry/hooks/use-mounted';

const APPLE_MODIFIER_GLYPHS: Record<string, string> = {
  Alt: '⌥',
  Control: '⌃',
  Meta: '⌘',
  Shift: '⇧',
};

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

/**
 * Returns a formatter for hotkeys on the current platform. The platform is
 * unknown on the server, so it formats nothing until mounted.
 */
export function useFormatShortcut() {
  const editor = useOptionalEditor();
  const mounted = useMounted();

  return (keys?: ShortcutKeys): Shortcut | undefined => {
    if (!keys || !mounted) return undefined;

    const ownerDoc =
      editor?.api.dom.resolveWindow()?.document ??
      (typeof document === 'undefined' ? undefined : document);

    if (!ownerDoc) return undefined;

    const apple = usesAppleDOMHotkeys(ownerDoc);
    const spec =
      typeof keys === 'object' && 'apple' in keys
        ? keys[apple ? 'apple' : 'other']
        : keys;
    const shortcuts = ariaKeyShortcuts(spec, {
      platform: apple ? 'apple' : 'other',
    });

    if (!shortcuts) return undefined;

    const [combo] = shortcuts.split(' ');

    return {
      ariaKeyShortcuts: shortcuts,
      label: apple
        ? combo
            .split('+')
            .map((key) => APPLE_MODIFIER_GLYPHS[key] ?? key)
            .join('')
        : combo.replace('Control', 'Ctrl'),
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
