import type { NodeKey } from '../core';
import { SHORT_KEY_ALIASES, SHORT_MODS } from '../core/keymap-compile';
import { isObj, isString } from '../core/plugin-utils';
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
/** Normalized hotkey string or list of hotkey strings. */
export type HotkeySpec = string | readonly string[];
/** Options controlling hotkey matching behavior and platform mapping. */
export interface HotkeyMatchOptions {
  readonly ignoreModifiers?: boolean;
  readonly platform?: HotkeyPlatform;
}
/** Predicate returning whether a keyboard event matches a hotkey specification. */
export type HotkeyMatcher = (event: HotkeyEventLike) => boolean;
/** Target block key and drop-edge orientation resolved during DOM drag-and-drop. */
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

const ARIA_NAMED: Readonly<Record<string, string>> = {
  arrowdown: 'ArrowDown',
  arrowleft: 'ArrowLeft',
  arrowright: 'ArrowRight',
  arrowup: 'ArrowUp',
  backspace: 'Backspace',
  delete: 'Delete',
  end: 'End',
  enter: 'Enter',
  escape: 'Escape',
  home: 'Home',
  insert: 'Insert',
  pagedown: 'PageDown',
  pageup: 'PageUp',
  space: 'Space',
  tab: 'Tab',
};

function formatAriaKeyPart(part: string): string {
  if (part === ' ') return 'Space';
  const trimmed = part.trim();
  const mapped =
    SHORT_KEY_ALIASES[trimmed.toLowerCase()] ?? trimmed.toLowerCase();
  if (Object.hasOwn(ARIA_NAMED, mapped)) return ARIA_NAMED[mapped];
  const stripped = stripKeyPrefix(mapped);
  if (stripped) return stripped.toUpperCase();
  if (/^f(?:[1-9]|1\d|2[0-4])$/.test(mapped)) return mapped.toUpperCase();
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
      mods[
        (mod === 'Mod'
          ? platform === 'apple'
            ? 'Meta'
            : 'Ctrl'
          : mod) as keyof typeof mods
      ] = opt ? 'any' : true;
    }
  }
  return { ...mods, key: parts.at(-1) ?? '' };
}

function matchesSingleHotkey(
  spec: string,
  event: HotkeyEventLike,
  platform: HotkeyPlatform,
  ignore = false
): boolean {
  const p = parseHotkeyCombo(spec, platform);
  if (
    !p ||
    (!ignore &&
      (isAltGraphEvent(event) ||
        (p.Alt !== 'any' && Boolean(event.altKey) !== p.Alt) ||
        (p.Ctrl !== 'any' && Boolean(event.ctrlKey) !== p.Ctrl) ||
        (p.Meta !== 'any' && Boolean(event.metaKey) !== p.Meta) ||
        (p.Shift !== 'any' && Boolean(event.shiftKey) !== p.Shift)))
  ) {
    return false;
  }
  const specKey = normalizeSpecKey(p.key);
  return Boolean(
    specKey &&
    eventHotkeyKeys(event, platform === 'apple', !ignore).includes(specKey)
  );
}

const isEventLike = (v: unknown): v is HotkeyEventLike =>
  isObj(v) && isString((v as { key?: unknown }).key);

const matchSpec = (
  spec: HotkeySpec,
  event: HotkeyEventLike,
  opts?: HotkeyMatchOptions
): boolean => {
  const platform =
    opts?.platform ?? (usesAppleDOMHotkeys(event) ? 'apple' : 'standard');
  return (isString(spec) ? [spec] : spec).some((item) =>
    matchesSingleHotkey(item, event, platform, opts?.ignoreModifiers === true)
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
  a?: HotkeyEventLike | HotkeyMatchOptions,
  b?: HotkeyEventLike | HotkeyMatchOptions
): boolean | HotkeyMatcher {
  if (isEventLike(a)) {
    return matchSpec(spec, a, b as HotkeyMatchOptions | undefined);
  }
  if (isEventLike(b)) return matchSpec(spec, b, a);
  return (event: HotkeyEventLike) => matchSpec(spec, event, a);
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
  for (const combo of isString(spec) ? [spec] : spec) {
    const p = parseHotkeyCombo(combo, platform);
    if (!p) continue;
    let keyPart = formatAriaKeyPart(p.key);
    if (!keyPart) continue;
    if (p.Shift) {
      keyPart = keyPart === '<' ? ',' : keyPart === '>' ? '.' : keyPart;
    }
    const parts = [
      ...(p.Ctrl === true ? ['Control'] : []),
      ...(p.Alt === true ? ['Alt'] : []),
      ...(p.Shift === true ? ['Shift'] : []),
      ...(p.Meta === true ? ['Meta'] : []),
      keyPart,
    ];
    seen.add(parts.join('+'));
  }
  return seen.size ? [...seen].join(' ') : undefined;
}

/** Low-level DOM editing command helpers bound to the active document. */
export const domCommands = {
  blur: (target?: HTMLElement | null): void => {
    const active = getActiveElement();
    (target ?? (active instanceof HTMLElement ? active : null))?.blur();
  },
  focus: (target: HTMLElement | null | undefined): boolean =>
    Boolean(target && (target.focus({ preventScroll: false }), true)),
  insertData: 'insertData',
  scrollIntoView: (
    target: Element | null | undefined,
    options?: ScrollIntoViewOptions
  ): void => {
    target?.scrollIntoView(options ?? { block: 'nearest' });
  },
} as const;
