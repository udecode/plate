import { resolveWindow } from 'platejs';
import {
  ariaKeyShortcuts,
  type HotkeySpec,
  usesAppleDOMHotkeys,
} from 'platejs/dom';
import { formatShortcutLabel, useOptionalEditor } from 'platejs/react';
import type * as React from 'react';

import { useMounted } from '@/registry/hooks/use-mounted';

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
      (editor ? resolveWindow(editor) : undefined)?.document ??
      (typeof document === 'undefined' ? undefined : document);

    if (!ownerDoc) return undefined;

    const platform = usesAppleDOMHotkeys(ownerDoc) ? 'apple' : 'other';
    const spec =
      typeof keys === 'object' && 'apple' in keys ? keys[platform] : keys;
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
