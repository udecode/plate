import type { Editor } from '../core/editor';
import { normalizeShortcutCombo } from '../core/keymap';
import { hostOf } from '../core/reader';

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
  const physical = code.replace(/^(Key|Digit)/, '').toLowerCase();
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
  return listOf(keys).some((k) => pressed.includes(normalizeShortcutCombo(k)));
}
/** Combinations as the value of `aria-keyshortcuts`. */
export function ariaKeyShortcuts(
  keys: string | readonly string[] | null | undefined,
  { platform }: HotkeyOptions = {}
): string | undefined {
  const isApple = platform ? platform === 'apple' : usesAppleDOMHotkeys();
  const names: Readonly<Record<string, string>> = {
    ctrl: 'Control',
    mod: isApple ? 'Meta' : 'Control',
    '+': 'Plus',
  };
  const all = listOf(keys ?? []).map((each) =>
    normalizeShortcutCombo(each)
      .split(/\+(?=.)/)
      .map(
        (name) =>
          names[name] ??
          name.replace(
            /^(arrow|page)?(.)/,
            (_, head: string | undefined, char: string) =>
              (head ? head[0].toUpperCase() + head.slice(1) : '') +
              char.toUpperCase()
          )
      )
      .join('+')
  );
  return all.length ? [...new Set(all)].join(' ') : undefined;
}
type ComposingKey = Readonly<{
  isComposing?: boolean;
  keyCode?: number;
  key?: string;
}>;
type ComposingKeyLike = ComposingKey & Readonly<{ nativeEvent?: ComposingKey }>;
export const isImeKey = (e?: ComposingKey): boolean =>
  !!e && (!!e.isComposing || e.keyCode === 229 || e.key === 'Process');
/** Whether an input method has the key, or a mounted view of `editor` is composing. */
export const isComposingKeyEvent = (
  event: ComposingKeyLike,
  editor?: Editor | null
): boolean => {
  if (isImeKey(event) || isImeKey(event.nativeEvent)) return true;
  if (editor) {
    for (const { view } of hostOf(editor).mounted) {
      if (view.composing) return true;
    }
  }
  return false;
};

type ShiftEnterKeyLike = KeyPress &
  Readonly<{ nativeEvent?: Event; target?: EventTarget | null }>;
/** Tracks a recent `Shift+Enter` keydown so composers keep newlines across iPadOS Safari replays. */
export function createShiftEnterReplayGuard({
  windowMs = 250,
}: Readonly<{ windowMs?: number }> = {}): Readonly<{
  onKeyDown: (event: ShiftEnterKeyLike) => boolean;
  reset: () => void;
}> {
  let shiftEnterAt: number | null = null;
  const now = () =>
    typeof performance !== 'undefined' ? performance.now() : Date.now();
  return {
    onKeyDown(event) {
      const { altKey, ctrlKey, key, metaKey, shiftKey } = event;
      if (!key || /^(Alt|Control|Meta|Shift)$/.test(key)) return false;
      if (key === 'Enter' && !metaKey && !ctrlKey && !altKey) {
        if (shiftKey) {
          shiftEnterAt = now();
          return false;
        }
        if (shiftEnterAt !== null) {
          const elapsed = now() - shiftEnterAt;
          shiftEnterAt = null;
          const target = event.target as
            | { defaultView?: Window | null; ownerDocument?: Document | null }
            | null
            | undefined;
          const win = (target?.ownerDocument?.defaultView ??
            target?.defaultView ??
            globalThis) as typeof globalThis;
          const platform = win.navigator?.platform ?? '';
          const isTouchApple =
            /iphone|ipad|ipod/i.test(platform) ||
            (/mac/i.test(platform) && (win.navigator?.maxTouchPoints ?? 0) > 1);
          return (
            (typeof win.KeyboardEvent === 'function' &&
              !((event.nativeEvent ?? event) instanceof win.KeyboardEvent)) ||
            (elapsed <= windowMs && isTouchApple)
          );
        }
      }
      shiftEnterAt = null;
      return false;
    },
    reset: () => {
      shiftEnterAt = null;
    },
  };
}
