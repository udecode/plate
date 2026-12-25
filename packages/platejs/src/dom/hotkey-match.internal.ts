import { SHORT_KEY_ALIASES } from '../core/keymap-compile';

/** Operating system family used to interpret modifier keys in hotkey specs. */
export type HotkeyPlatform = 'apple' | 'other' | 'standard';

/** Minimal keyboard event shape accepted by hotkey matching helpers. */
export interface HotkeyEventLike {
  readonly altKey?: boolean;
  readonly code?: string;
  readonly ctrlKey?: boolean;
  readonly getModifierState?: (key: 'AltGraph') => boolean;
  readonly key: string;
  readonly metaKey?: boolean;
  readonly shiftKey?: boolean;
}

const KEY_OR_DIGIT = /^(?:key([a-z])|digit([0-9]))$/;

export const stripKeyPrefix = (low: string) => {
  const m = KEY_OR_DIGIT.exec(low);
  return m ? (m[1] ?? m[2]) : null;
};

export const isAltGraphEvent = (e: HotkeyEventLike): boolean =>
  Boolean(
    e.ctrlKey && e.altKey && !e.metaKey && e.getModifierState?.('AltGraph')
  );

export function normalizeSpecKey(token: string): string {
  if (token === ' ') return ' ';
  const low = token.trim().toLowerCase();
  const folded = low === 'i\u0307' ? 'i' : low;
  const mapped = SHORT_KEY_ALIASES[folded];
  return folded === 'space' || mapped === 'space' ? ' ' : (mapped ?? folded);
}

/** Ordered key tokens an event matches: exact key/code first, layout fallbacks second. */
export function eventHotkeyKeys(
  e: HotkeyEventLike,
  apple: boolean,
  allowFallback = true
): readonly string[] {
  const norm = normalizeSpecKey(e.key ?? '');
  const code = (e.code ?? '').trim().toLowerCase();
  const isDigit = norm.length === 1 && norm >= '0' && norm <= '9';
  const keys = norm === ' ' ? [' ', 'space'] : norm ? [norm] : [];
  if (code) {
    keys.push(code);
    if (SHORT_KEY_ALIASES[code]) keys.push(SHORT_KEY_ALIASES[code]);
    if (allowFallback) {
      const m = KEY_OR_DIGIT.exec(code);
      if (m?.[2] && !isDigit && (e.metaKey || (e.ctrlKey && !e.altKey))) {
        keys.push(m[2]);
      } else if (m?.[1] && apple && e.altKey && (e.metaKey || e.ctrlKey)) {
        keys.push(m[1]);
      }
    }
  } else if (isDigit) {
    keys.push(`digit${norm}`);
  } else if (norm.length === 1 && norm >= 'a' && norm <= 'z') {
    keys.push(`key${norm}`);
  }
  return keys;
}
