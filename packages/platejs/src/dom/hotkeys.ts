import type { NodeKey } from '../core';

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

const appleNavigatorCache = new WeakMap<Navigator, boolean>();

/** Returns true when running in an Apple platform environment (macOS/iOS/iPadOS). */
export function usesAppleDOMHotkeys(target?: unknown): boolean {
  let nav: Navigator | null = null;
  if (target && typeof target === 'object') {
    const rec = target as {
      readonly defaultView?: { readonly navigator?: Navigator } | null;
      readonly navigator?: Navigator;
      readonly ownerDocument?: {
        readonly defaultView?: { readonly navigator?: Navigator } | null;
      } | null;
      readonly view?: { readonly navigator?: Navigator } | null;
    };
    nav =
      rec.view?.navigator ??
      rec.defaultView?.navigator ??
      rec.ownerDocument?.defaultView?.navigator ??
      rec.navigator ??
      null;
  }
  if (!nav) {
    if (typeof window === 'undefined' || !window.navigator) return false;
    nav = window.navigator;
  }
  const cached = appleNavigatorCache.get(nav);
  if (cached !== undefined) return cached;
  const ua = typeof nav.userAgent === 'string' ? nav.userAgent : '';
  let result = false;
  if (!/android/i.test(ua)) {
    const navPlatform = typeof nav.platform === 'string' ? nav.platform : '';
    const platform = (
      navPlatform ||
      (nav as { userAgentData?: { platform?: string } }).userAgentData
        ?.platform ||
      ua
    ).toLowerCase();
    result = /mac|iphone|ipad|ipod/.test(platform);
  }
  appleNavigatorCache.set(nav, result);
  return result;
}

const closedShadowRoots = new WeakMap<Element, ShadowRoot>();

/** Registers a closed ShadowRoot for its host element so `getActiveElement` can pierce it. */
export function registerClosedShadowRoot(
  host: Element,
  shadowRoot: ShadowRoot
): void {
  closedShadowRoots.set(host, shadowRoot);
}

/** Returns the active element piercing open and registered closed Shadow DOM roots when present. */
export function getActiveElement(
  rootDocument: Document | null | undefined = typeof document !== 'undefined'
    ? document
    : null
): Element | null {
  if (!rootDocument) return null;
  let active: Element | null = rootDocument.activeElement;
  while (active) {
    const next = (active.shadowRoot ?? closedShadowRoots.get(active))
      ?.activeElement;
    if (!next || next === active) break;
    active = next;
  }
  return active;
}

const CODE_CHAR_TOKENS: Readonly<Record<string, string>> = {
  add: '+',
  backquote: '`',
  backslash: '\\',
  bracketleft: '[',
  bracketright: ']',
  comma: ',',
  equal: '=',
  minus: '-',
  period: '.',
  plus: '+',
  quote: "'",
  semicolon: ';',
  slash: '/',
};

const NAMED_KEY_TOKENS: Readonly<Record<string, string>> = {
  arrowdown: 'arrowdown',
  arrowleft: 'arrowleft',
  arrowright: 'arrowright',
  arrowup: 'arrowup',
  backspace: 'backspace',
  del: 'delete',
  delete: 'delete',
  down: 'arrowdown',
  end: 'end',
  enter: 'enter',
  esc: 'escape',
  escape: 'escape',
  home: 'home',
  ins: 'insert',
  insert: 'insert',
  left: 'arrowleft',
  pagedown: 'pagedown',
  pageup: 'pageup',
  return: 'enter',
  right: 'arrowright',
  space: ' ',
  spacebar: ' ',
  tab: 'tab',
  up: 'arrowup',
};

const ARIA_NAMED_KEYS: Readonly<Record<string, string>> = {
  arrowdown: 'ArrowDown',
  arrowleft: 'ArrowLeft',
  arrowright: 'ArrowRight',
  arrowup: 'ArrowUp',
  backspace: 'Backspace',
  del: 'Delete',
  delete: 'Delete',
  down: 'ArrowDown',
  end: 'End',
  enter: 'Enter',
  esc: 'Escape',
  escape: 'Escape',
  home: 'Home',
  ins: 'Insert',
  insert: 'Insert',
  left: 'ArrowLeft',
  pagedown: 'PageDown',
  pageup: 'PageUp',
  return: 'Enter',
  right: 'ArrowRight',
  space: 'Space',
  spacebar: 'Space',
  tab: 'Tab',
  up: 'ArrowUp',
};

const FUNCTION_KEY_RE = /^f(?:[1-9]|1\d|2[0-4])$/;

function normalizeKeyToken(token: string): string {
  const low = token.trim().toLowerCase();
  if (Object.hasOwn(CODE_CHAR_TOKENS, low)) return CODE_CHAR_TOKENS[low];
  if (Object.hasOwn(NAMED_KEY_TOKENS, low)) return NAMED_KEY_TOKENS[low];
  if (low.startsWith('key') && low.length === 4) return low.slice(3);
  if (low.startsWith('digit') && low.length === 6) return low.slice(5);
  return low;
}

function formatAriaKeyPart(part: string): string {
  const trimmed = part.trim();
  const low = trimmed.toLowerCase();
  if (low === ' ') return 'Space';
  if (Object.hasOwn(CODE_CHAR_TOKENS, low)) return CODE_CHAR_TOKENS[low];
  if (Object.hasOwn(ARIA_NAMED_KEYS, low)) return ARIA_NAMED_KEYS[low];
  if (low.startsWith('key') && low.length === 4) {
    return low.slice(3).toUpperCase();
  }
  if (low.startsWith('digit') && low.length === 6) return low.slice(5);
  if (FUNCTION_KEY_RE.test(low)) return low.toUpperCase();
  return trimmed.length === 1 ? trimmed.toUpperCase() : trimmed;
}

function splitHotkeyParts(spec: string): string[] {
  return spec
    .replaceAll('++', '+add')
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean);
}

function matchesSingleHotkey(
  spec: string,
  event: HotkeyEventLike,
  platform: HotkeyPlatform,
  ignoreModifiers = false
): boolean {
  const parts = splitHotkeyParts(spec);
  if (parts.length === 0) return false;

  let wantAlt: boolean | 'any' = false;
  let wantCtrl: boolean | 'any' = false;
  let wantMeta: boolean | 'any' = false;
  let wantShift: boolean | 'any' = false;
  let keyToken = '';

  for (let i = 0; i < parts.length; i += 1) {
    const raw = parts[i];
    const optional = raw.endsWith('?') && raw.length > 1;
    const low = (optional ? raw.slice(0, -1) : raw).toLowerCase();
    const expected: boolean | 'any' = optional ? 'any' : true;
    if (i < parts.length - 1) {
      if (low === 'mod') {
        if (platform === 'apple') wantMeta = expected;
        else wantCtrl = expected;
      } else if (low === 'ctrl' || low === 'control' || low === 'ctl') {
        wantCtrl = expected;
      } else if (
        low === 'meta' ||
        low === 'cmd' ||
        low === 'command' ||
        low === 'win' ||
        low === 'windows'
      ) {
        wantMeta = expected;
      } else if (low === 'alt' || low === 'opt' || low === 'option') {
        wantAlt = expected;
      } else if (low === 'shift') {
        wantShift = expected;
      }
    } else {
      keyToken = normalizeKeyToken(raw);
    }
  }

  if (
    !ignoreModifiers &&
    event.ctrlKey &&
    event.altKey &&
    !event.metaKey &&
    event.getModifierState?.('AltGraph')
  ) {
    return false;
  }

  if (
    !ignoreModifiers &&
    ((wantAlt !== 'any' && Boolean(event.altKey) !== wantAlt) ||
      (wantCtrl !== 'any' && Boolean(event.ctrlKey) !== wantCtrl) ||
      (wantMeta !== 'any' && Boolean(event.metaKey) !== wantMeta) ||
      (wantShift !== 'any' && Boolean(event.shiftKey) !== wantShift))
  ) {
    return false;
  }

  const evKey = normalizeKeyToken(event.key ?? '');
  const evCode = normalizeKeyToken(event.code ?? '');
  return evKey === keyToken || (evCode !== '' && evCode === keyToken);
}

function isHotkeyEventLike(value: unknown): value is HotkeyEventLike {
  return (
    typeof value === 'object' &&
    value !== null &&
    'key' in value &&
    typeof (value as { key?: unknown }).key === 'string'
  );
}

function matchHotkeySpec(
  spec: HotkeySpec,
  event: HotkeyEventLike,
  options?: HotkeyMatchOptions
): boolean {
  const platform =
    options?.platform ?? (usesAppleDOMHotkeys(event) ? 'apple' : 'standard');
  const ignoreModifiers = options?.ignoreModifiers === true;
  const list = typeof spec === 'string' ? [spec] : spec;
  for (const item of list) {
    if (matchesSingleHotkey(item, event, platform, ignoreModifiers)) {
      return true;
    }
  }
  return false;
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
  const opts = eventOrOptions;
  return (event: HotkeyEventLike) => matchHotkeySpec(spec, event, opts);
}

/** Formats one or more hotkey specs into an ARIA `aria-keyshortcuts` attribute string. */
export function ariaKeyShortcuts(
  spec: HotkeySpec | undefined,
  options?: { readonly platform?: HotkeyPlatform }
): string | undefined {
  if (!spec) return undefined;
  const platform =
    options?.platform ?? (usesAppleDOMHotkeys() ? 'apple' : 'standard');
  const list = typeof spec === 'string' ? [spec] : spec;
  const seen = new Set<string>();
  const formatted: string[] = [];
  for (const combo of list) {
    const parts = splitHotkeyParts(combo);
    if (parts.length === 0) continue;
    let hasCtrl = false;
    let hasAlt = false;
    let hasShift = false;
    let hasMeta = false;
    let keyPart = '';

    for (let i = 0; i < parts.length; i += 1) {
      const raw = parts[i];
      const low = (
        raw.endsWith('?') && raw.length > 1 ? raw.slice(0, -1) : raw
      ).toLowerCase();
      if (i < parts.length - 1) {
        if (low === 'mod') {
          if (platform === 'apple') hasMeta = true;
          else hasCtrl = true;
        } else if (low === 'ctrl' || low === 'control' || low === 'ctl') {
          hasCtrl = true;
        } else if (
          low === 'meta' ||
          low === 'cmd' ||
          low === 'command' ||
          low === 'win' ||
          low === 'windows'
        ) {
          hasMeta = true;
        } else if (low === 'alt' || low === 'opt' || low === 'option') {
          hasAlt = true;
        } else if (low === 'shift') {
          hasShift = true;
        }
      } else {
        keyPart = formatAriaKeyPart(raw);
      }
    }

    if (!keyPart) continue;
    if (hasShift) {
      if (keyPart === '<') keyPart = ',';
      else if (keyPart === '>') keyPart = '.';
    }
    const out: string[] = [];
    if (hasCtrl) out.push('Control');
    if (hasAlt) out.push('Alt');
    if (hasShift) out.push('Shift');
    if (hasMeta) out.push('Meta');
    out.push(keyPart);
    const shortcut = out.join('+');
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
    const el =
      target ??
      (getActiveElement() instanceof HTMLElement
        ? (getActiveElement() as HTMLElement)
        : null);
    el?.blur();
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
