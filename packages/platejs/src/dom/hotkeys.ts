import type { NodeKey } from '../core';
import { SHORT_KEY_ALIASES, SHORT_MODS } from '../core/keymap-compile';
import {
  eventHotkeyKeys,
  type HotkeyEventLike,
  type HotkeyPlatform,
  isAltGraphEvent,
  normalizeSpecKey,
  stripKeyPrefix,
} from './hotkey-match.internal';
import { getActiveElement, usesAppleDOMHotkeys } from './platform';

export type { HotkeyEventLike, HotkeyPlatform };
/** Single keyboard shortcut string or list of equivalent shortcut strings. */
export type HotkeySpec = string | readonly string[];
/** Options customizing platform and modifier matching for hotkey checks. */
export interface HotkeyMatchOptions {
  readonly ignoreModifiers?: boolean;
  readonly platform?: HotkeyPlatform;
}
/** Predicate testing whether a keyboard event matches a compiled hotkey. */
export type HotkeyMatcher = (event: HotkeyEventLike) => boolean;
/** Target node key and edge describing where a dragged block would drop. */
export type DOMDropEdge = Readonly<{
  axis?: 'x' | 'y';
  edge: 'after' | 'before' | 'bottom' | 'left' | 'right' | 'top';
  key: NodeKey;
}>;
export {
  getActiveElement,
  registerClosedShadowRoot,
  usesAppleDOMHotkeys,
} from './platform';

const buildNamed = (list: string): Readonly<Record<string, string>> => {
  const out: Record<string, string> = {};
  for (const k of list.split(' ')) out[k.toLowerCase()] = k;
  return out;
};

const ARIA_NAMED_KEYS =
  /*#__PURE__*/
  buildNamed(
    'ArrowDown ArrowLeft ArrowRight ArrowUp Backspace Delete End Enter Escape Home Insert PageDown PageUp Space Tab'
  );
const FUNCTION_KEY_RE = /^f(?:[1-9]|1\d|2[0-4])$/;

function formatAriaKeyPart(part: string): string {
  if (part === ' ') return 'Space';
  const trimmed = part.trim();
  const mapped =
    SHORT_KEY_ALIASES[trimmed.toLowerCase()] ?? trimmed.toLowerCase();
  if (Object.hasOwn(ARIA_NAMED_KEYS, mapped)) return ARIA_NAMED_KEYS[mapped];
  const stripped = stripKeyPrefix(mapped);
  if (stripped) return stripped.toUpperCase();
  if (FUNCTION_KEY_RE.test(mapped)) return mapped.toUpperCase();
  return mapped.length === 1 ? mapped.toUpperCase() : trimmed;
}

type ModWant = boolean | 'any';

function parseHotkeyCombo(spec: string, platform: HotkeyPlatform) {
  if (!spec) return null;
  const parts =
    spec === '+' || spec === ' '
      ? [spec]
      : spec
          .replaceAll('++', '+add')
          .split('+')
          .map((p, i, arr) =>
            i === arr.length - 1 && p === ' ' ? ' ' : p.trim()
          )
          .filter(Boolean);
  if (!parts.length) return null;
  const mods: Record<'Alt' | 'Ctrl' | 'Meta' | 'Shift', ModWant> = {
    Alt: false,
    Ctrl: false,
    Meta: false,
    Shift: false,
  };
  for (let i = 0; i < parts.length - 1; i += 1) {
    const raw = parts[i];
    const opt = raw.endsWith('?') && raw.length > 1;
    const mod = SHORT_MODS[(opt ? raw.slice(0, -1) : raw).toLowerCase()];
    if (mod) {
      const slot =
        mod === 'Mod' ? (platform === 'apple' ? 'Meta' : 'Ctrl') : mod;
      mods[slot as keyof typeof mods] = opt ? 'any' : true;
    }
  }
  return { ...mods, key: parts.at(-1) ?? '' };
}

function matchesSingleHotkey(
  spec: string,
  event: HotkeyEventLike,
  platform: HotkeyPlatform,
  ignoreModifiers = false
): boolean {
  const parsed = parseHotkeyCombo(spec, platform);
  if (!parsed) return false;
  if (
    !ignoreModifiers &&
    (isAltGraphEvent(event) ||
      (parsed.Alt !== 'any' && Boolean(event.altKey) !== parsed.Alt) ||
      (parsed.Ctrl !== 'any' && Boolean(event.ctrlKey) !== parsed.Ctrl) ||
      (parsed.Meta !== 'any' && Boolean(event.metaKey) !== parsed.Meta) ||
      (parsed.Shift !== 'any' && Boolean(event.shiftKey) !== parsed.Shift))
  ) {
    return false;
  }
  const specKey = normalizeSpecKey(parsed.key);
  return Boolean(
    specKey &&
    eventHotkeyKeys(event, platform === 'apple', !ignoreModifiers).includes(
      specKey
    )
  );
}

const isHotkeyEventLike = (value: unknown): value is HotkeyEventLike =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { key?: unknown }).key === 'string';

const matchHotkeySpec = (
  spec: HotkeySpec,
  event: HotkeyEventLike,
  options?: HotkeyMatchOptions
): boolean => {
  const platform =
    options?.platform ?? (usesAppleDOMHotkeys(event) ? 'apple' : 'standard');
  const ignore = options?.ignoreModifiers === true;
  return (typeof spec === 'string' ? [spec] : spec).some((item) =>
    matchesSingleHotkey(item, event, platform, ignore)
  );
};

/** Matches a keyboard event against one or more normalized hotkey strings (e.g. `mod+b`), or returns a reusable matcher when called without an event. */
export function isHotkey(
  spec: HotkeySpec,
  event: HotkeyEventLike,
  options?: HotkeyMatchOptions
): boolean;
export function isHotkey(
  spec: HotkeySpec,
  options: HotkeyMatchOptions,
  event: HotkeyEventLike
): boolean;
export function isHotkey(
  spec: HotkeySpec,
  options?: HotkeyMatchOptions
): HotkeyMatcher;
export function isHotkey(
  spec: HotkeySpec,
  eventOrOptions?: HotkeyEventLike | HotkeyMatchOptions,
  optionsOrEvent?: HotkeyEventLike | HotkeyMatchOptions
): boolean | HotkeyMatcher {
  if (isHotkeyEventLike(eventOrOptions)) {
    return matchHotkeySpec(
      spec,
      eventOrOptions,
      optionsOrEvent as HotkeyMatchOptions | undefined
    );
  }
  if (isHotkeyEventLike(optionsOrEvent)) {
    return matchHotkeySpec(spec, optionsOrEvent, eventOrOptions);
  }
  return (event: HotkeyEventLike) =>
    matchHotkeySpec(spec, event, eventOrOptions);
}

/** Formats one or more hotkey specs into an ARIA `aria-keyshortcuts` attribute string. */
export function ariaKeyShortcuts(
  spec: HotkeySpec | undefined,
  options?: { readonly platform?: HotkeyPlatform }
): string | undefined {
  if (!spec) return undefined;
  const platform =
    options?.platform ?? (usesAppleDOMHotkeys() ? 'apple' : 'standard');
  const seen = new Set<string>();
  for (const combo of typeof spec === 'string' ? [spec] : spec) {
    const parsed = parseHotkeyCombo(combo, platform);
    if (!parsed) continue;
    let keyPart = formatAriaKeyPart(parsed.key);
    if (!keyPart) continue;
    if (parsed.Shift) {
      if (keyPart === '<') keyPart = ',';
      else if (keyPart === '>') keyPart = '.';
    }
    const parts: string[] = [];
    if (parsed.Ctrl === true) parts.push('Control');
    if (parsed.Alt === true) parts.push('Alt');
    if (parsed.Shift === true) parts.push('Shift');
    if (parsed.Meta === true) parts.push('Meta');
    parts.push(keyPart);
    seen.add(parts.join('+'));
  }
  return seen.size > 0 ? [...seen].join(' ') : undefined;
}

/** Low-level DOM editing command helpers bound to the active document. */
export const domCommands = {
  blur: (target?: HTMLElement | null): void => {
    const active = getActiveElement();
    (target ?? (active instanceof HTMLElement ? active : null))?.blur();
  },
  focus: (target: HTMLElement | null | undefined): boolean => {
    if (!target) return false;
    target.focus({ preventScroll: false });
    return true;
  },
  insertData: 'insertData',
  scrollIntoView: (
    target: Element | null | undefined,
    options?: ScrollIntoViewOptions
  ): void => {
    target?.scrollIntoView(options ?? { block: 'nearest' });
  },
} as const;
