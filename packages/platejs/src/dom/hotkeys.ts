import type { NodeKey } from '../core';
import { getActiveElement, usesAppleDOMHotkeys } from './platform';

/** Operating system family used to interpret modifier keys in hotkey specs. */
export type HotkeyPlatform = 'apple' | 'other' | 'standard';

/** Single keyboard shortcut string or list of equivalent shortcut strings. */
export type HotkeySpec = string | readonly string[];

/** Options customizing platform and modifier matching for hotkey checks. */
export interface HotkeyMatchOptions {
  readonly ignoreModifiers?: boolean;
  readonly platform?: HotkeyPlatform;
}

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

const buildMap = (
  pairs: string,
  named = ''
): Readonly<Record<string, string>> => {
  const out: Record<string, string> = {};
  for (const p of pairs.split(' ')) {
    const [k, v] = p.split(':');
    out[k] = v;
  }
  for (const k of named ? named.split(' ') : []) out[k.toLowerCase()] = k;
  return out;
};

const CODE_CHAR_TOKENS =
  /*#__PURE__*/
  buildMap(
    "add:+ backquote:` backslash:\\ bracketleft:[ bracketright:] comma:, equal:= minus:- period:. plus:+ quote:' semicolon:; slash:/"
  );

const ARIA_NAMED_KEYS =
  /*#__PURE__*/
  buildMap(
    'del:Delete down:ArrowDown esc:Escape ins:Insert left:ArrowLeft return:Enter right:ArrowRight spacebar:Space up:ArrowUp',
    'ArrowDown ArrowLeft ArrowRight ArrowUp Backspace Delete End Enter Escape Home Insert PageDown PageUp Space Tab'
  );

const FUNCTION_KEY_RE = /^f(?:[1-9]|1\d|2[0-4])$/;
const CTRL_RE = /^(?:ctrl|control|ctl)$/;
const META_RE = /^(?:meta|cmd|command|win|windows)$/;
const ALT_RE = /^(?:alt|opt|option)$/;

const stripKeyPrefix = (low: string) =>
  low.startsWith('key') && low.length === 4
    ? low.slice(3)
    : low.startsWith('digit') && low.length === 6
      ? low.slice(5)
      : null;

function normalizeKeyToken(token: string): string {
  const low = token.trim().toLowerCase();
  if (Object.hasOwn(CODE_CHAR_TOKENS, low)) return CODE_CHAR_TOKENS[low];
  if (Object.hasOwn(ARIA_NAMED_KEYS, low)) {
    const k = ARIA_NAMED_KEYS[low];
    return k === 'Space' ? ' ' : k.toLowerCase();
  }
  return stripKeyPrefix(low) ?? low;
}

function formatAriaKeyPart(part: string): string {
  const trimmed = part.trim();
  const low = trimmed.toLowerCase();
  if (low === ' ') return 'Space';
  if (Object.hasOwn(CODE_CHAR_TOKENS, low)) return CODE_CHAR_TOKENS[low];
  if (Object.hasOwn(ARIA_NAMED_KEYS, low)) return ARIA_NAMED_KEYS[low];
  const stripped = stripKeyPrefix(low);
  if (stripped) return stripped.toUpperCase();
  if (FUNCTION_KEY_RE.test(low)) return low.toUpperCase();
  return trimmed.length === 1 ? trimmed.toUpperCase() : trimmed;
}

type ModWant = boolean | 'any';

function parseHotkeyCombo(spec: string, platform: HotkeyPlatform) {
  const parts = spec
    .replaceAll('++', '+add')
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;
  let alt: ModWant = false;
  let ctrl: ModWant = false;
  let meta: ModWant = false;
  let shift: ModWant = false;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const raw = parts[i];
    const optional = raw.endsWith('?') && raw.length > 1;
    const low = (optional ? raw.slice(0, -1) : raw).toLowerCase();
    const want: ModWant = optional ? 'any' : true;
    if (low === 'mod') {
      if (platform === 'apple') meta = want;
      else ctrl = want;
    } else if (CTRL_RE.test(low)) ctrl = want;
    else if (META_RE.test(low)) meta = want;
    else if (ALT_RE.test(low)) alt = want;
    else if (low === 'shift') shift = want;
  }
  return { alt, ctrl, key: parts.at(-1) ?? '', meta, shift };
}

function matchesSingleHotkey(
  spec: string,
  event: HotkeyEventLike,
  platform: HotkeyPlatform,
  ignoreModifiers = false
): boolean {
  const parsed = parseHotkeyCombo(spec, platform);
  if (!parsed) return false;
  if (!ignoreModifiers) {
    if (
      event.ctrlKey &&
      event.altKey &&
      !event.metaKey &&
      event.getModifierState?.('AltGraph')
    ) {
      return false;
    }
    if (
      (['alt', 'ctrl', 'meta', 'shift'] as const).some(
        (m) => parsed[m] !== 'any' && Boolean(event[`${m}Key`]) !== parsed[m]
      )
    ) {
      return false;
    }
  }
  const keyToken = normalizeKeyToken(parsed.key);
  const evKey = normalizeKeyToken(event.key ?? '');
  const evCode = normalizeKeyToken(event.code ?? '');
  return evKey === keyToken || (evCode !== '' && evCode === keyToken);
}

const isHotkeyEventLike = (value: unknown): value is HotkeyEventLike =>
  typeof value === 'object' &&
  value !== null &&
  'key' in value &&
  typeof (value as { key?: unknown }).key === 'string';

function matchHotkeySpec(
  spec: HotkeySpec,
  event: HotkeyEventLike,
  options?: HotkeyMatchOptions
): boolean {
  const platform =
    options?.platform ?? (usesAppleDOMHotkeys(event) ? 'apple' : 'standard');
  const ignoreModifiers = options?.ignoreModifiers === true;
  const list = typeof spec === 'string' ? [spec] : spec;
  return list.some((item) =>
    matchesSingleHotkey(item, event, platform, ignoreModifiers)
  );
}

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
  const formatted: string[] = [];
  for (const combo of typeof spec === 'string' ? [spec] : spec) {
    const parsed = parseHotkeyCombo(combo, platform);
    if (!parsed) continue;
    let keyPart = formatAriaKeyPart(parsed.key);
    if (!keyPart) continue;
    if (parsed.shift) {
      if (keyPart === '<') keyPart = ',';
      else if (keyPart === '>') keyPart = '.';
    }
    const shortcut = [
      ...(parsed.ctrl ? ['Control'] : []),
      ...(parsed.alt ? ['Alt'] : []),
      ...(parsed.shift ? ['Shift'] : []),
      ...(parsed.meta ? ['Meta'] : []),
      keyPart,
    ].join('+');
    if (!seen.has(shortcut)) {
      seen.add(shortcut);
      formatted.push(shortcut);
    }
  }
  return formatted.length > 0 ? formatted.join(' ') : undefined;
}

/** Low-level DOM editing command helpers bound to the active document. */
export const domCommands = {
  blur(target?: HTMLElement | null): void {
    const active = getActiveElement();
    (target ?? (active instanceof HTMLElement ? active : null))?.blur();
  },
  focus(target: HTMLElement | null | undefined): boolean {
    if (!target) return false;
    target.focus({ preventScroll: false });
    return true;
  },
  insertData: 'insertData',
  scrollIntoView(
    target: Element | null | undefined,
    options?: ScrollIntoViewOptions
  ): void {
    target?.scrollIntoView(options ?? { block: 'nearest' });
  },
} as const;
