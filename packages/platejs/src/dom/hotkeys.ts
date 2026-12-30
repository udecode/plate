import { normalizeShortcutCombo } from '../core/keymap';

/** What a key press has to have to be matched, so that a test or another framework can make one. */
export interface KeyPress {
  /** Missing when a browser fills in a field. */
  readonly key?: string;
  readonly code?: string;
  readonly altKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly shiftKey?: boolean;
  getModifierState?(key: 'AltGraph'): boolean;
}
/** Platform convention determining whether mod resolves to Meta (apple) or Control (standard). */
export type HotkeyPlatform = 'apple' | 'standard';
/** Options overriding platform detection when matching DOM keyboard shortcuts. */
export interface HotkeyOptions {
  readonly platform?: HotkeyPlatform;
}

/** Whether `mod` is the Command key, as on a Mac, an iPhone or an iPad. */
export const usesAppleDOMHotkeys = ({
  navigator,
}: Pick<Window, 'navigator'> | Partial<Window> = globalThis): boolean =>
  /mac|iphone|ipad|ipod/i.test(navigator?.platform ?? '');

/** The ways to write a key press as a combination, the closest one first. */
export function combosOf(
  event: KeyPress,
  isApple = usesAppleDOMHotkeys()
): readonly string[] {
  const { altKey, ctrlKey, metaKey, shiftKey, code = '' } = event;
  // AltGraph writes letters, though Windows reports it as Control and Alt.
  if (ctrlKey && altKey && event.getModifierState?.('AltGraph')) return [];
  const key = event.key === ' ' ? 'space' : (event.key?.toLowerCase() ?? '');
  const keys = [key];
  // Other scripts, Option on a Mac and Shift on a digit give a letter that no shortcut names.
  const physical = code.replace(/^(?:Key|Digit)/, '').toLowerCase();
  if (physical && physical !== key && !/^[a-z]$/.test(key)) keys.push(physical);
  const tail = (altKey ? 'alt+' : '') + (shiftKey ? 'shift+' : '');
  const meta = metaKey ? 'meta+' : '';
  const ctrl = ctrlKey ? 'ctrl+' : '';
  const heads = [meta + ctrl];
  if (isApple ? metaKey : ctrlKey) {
    heads.unshift(`mod+${isApple ? ctrl : meta}`);
  }
  return heads.flatMap((head) => keys.map((name) => head + tail + name));
}

const listOf = (keys: string | readonly string[]): readonly string[] =>
  typeof keys === 'string' ? [keys] : keys;
/** Whether a key press is one of some combinations, such as `mod+shift+z`. */
export function isHotkey(
  keys: string | readonly string[],
  event: KeyPress,
  { platform }: HotkeyOptions = {}
): boolean {
  const isApple = platform ? platform === 'apple' : usesAppleDOMHotkeys();
  const pressed = combosOf(event, isApple);
  return listOf(keys).some((each) =>
    pressed.includes(normalizeShortcutCombo(each))
  );
}
/** Combinations as the value of `aria-keyshortcuts`. */
export function ariaKeyShortcuts(
  keys: string | readonly string[] | null | undefined,
  { platform }: HotkeyOptions = {}
): string | undefined {
  const isApple = platform ? platform === 'apple' : usesAppleDOMHotkeys();
  const names: Readonly<Record<string, string>> = {
    alt: 'Alt',
    ctrl: 'Control',
    meta: 'Meta',
    mod: isApple ? 'Meta' : 'Control',
    shift: 'Shift',
    arrowdown: 'ArrowDown',
    arrowleft: 'ArrowLeft',
    arrowright: 'ArrowRight',
    arrowup: 'ArrowUp',
    pagedown: 'PageDown',
    pageup: 'PageUp',
    '+': 'Plus',
  };
  const all = listOf(keys ?? []).map((each) =>
    normalizeShortcutCombo(each)
      .split(/\+(?=.)/)
      .map(
        (name) => names[name] ?? name.charAt(0).toUpperCase() + name.slice(1)
      )
      .join('+')
  );
  return all.length ? [...new Set(all)].join(' ') : undefined;
}
/** Whether an input method has the key. A shortcut must leave such a key alone. */
export const isComposingKeyEvent = (
  event: Readonly<{ isComposing?: boolean; keyCode?: number; key?: string }>
): boolean =>
  event.isComposing === true ||
  event.keyCode === 229 ||
  event.key === 'Process';
