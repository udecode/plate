export type HotkeyPlatform = 'apple' | 'other' | 'standard';

export type HotkeySpec = string | readonly string[];

export type DOMDropEdge = 'bottom' | 'left' | 'right' | 'top';

/** Returns true when running in an Apple platform environment (macOS/iOS/iPadOS). */
export function usesAppleDOMHotkeys(_target?: unknown): boolean {
  if (typeof navigator === 'undefined') return false;
  const platform = (
    (navigator as { userAgentData?: { platform?: string } }).userAgentData
      ?.platform ??
    navigator.platform ??
    navigator.userAgent ??
    ''
  ).toLowerCase();
  return /mac|iphone|ipad|ipod/.test(platform);
}

/** Returns the active element piercing open Shadow DOM roots when present. */
export function getActiveElement(
  rootDocument: Document | null | undefined = typeof document !== 'undefined'
    ? document
    : null
): Element | null {
  if (!rootDocument) return null;
  let active: Element | null = rootDocument.activeElement;
  while (active?.shadowRoot?.activeElement) {
    active = active.shadowRoot.activeElement;
  }
  return active;
}

function normalizeKeyToken(token: string): string {
  const low = token.trim().toLowerCase();
  switch (low) {
    case 'esc': {
      return 'escape';
    }
    case 'return': {
      return 'enter';
    }
    case 'space':
    case 'spacebar': {
      return ' ';
    }
    case 'comma': {
      return ',';
    }
    case 'period': {
      return '.';
    }
    case 'plus': {
      return '+';
    }
    default: {
      if (low.startsWith('key') && low.length === 4) return low.slice(3);
      return low.startsWith('digit') && low.length === 6 ? low.slice(5) : low;
    }
  }
}

function matchesSingleHotkey(
  spec: string,
  event: Pick<
    KeyboardEvent,
    'altKey' | 'code' | 'ctrlKey' | 'key' | 'metaKey' | 'shiftKey'
  >,
  platform: HotkeyPlatform
): boolean {
  const parts = spec
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return false;

  let wantAlt = false;
  let wantCtrl = false;
  let wantMeta = false;
  let wantShift = false;
  let keyToken = '';

  for (let i = 0; i < parts.length; i += 1) {
    const low = parts[i].toLowerCase();
    if (i < parts.length - 1) {
      if (low === 'mod') {
        if (platform === 'apple') wantMeta = true;
        else wantCtrl = true;
      } else if (low === 'ctrl' || low === 'control') {
        wantCtrl = true;
      } else if (low === 'meta' || low === 'cmd' || low === 'command') {
        wantMeta = true;
      } else if (low === 'alt' || low === 'opt' || low === 'option') {
        wantAlt = true;
      } else if (low === 'shift') {
        wantShift = true;
      }
    } else {
      keyToken = normalizeKeyToken(parts[i]);
    }
  }

  if (
    Boolean(event.altKey) !== wantAlt ||
    Boolean(event.ctrlKey) !== wantCtrl ||
    Boolean(event.metaKey) !== wantMeta ||
    Boolean(event.shiftKey) !== wantShift
  ) {
    return false;
  }

  const evKey = normalizeKeyToken(event.key ?? '');
  const evCode = normalizeKeyToken(event.code ?? '');
  return evKey === keyToken || evCode === keyToken;
}

/** Matches a keyboard event against one or more normalized hotkey strings (e.g. `mod+b`). */
export function isHotkey(
  spec: HotkeySpec,
  event: Pick<
    KeyboardEvent,
    'altKey' | 'code' | 'ctrlKey' | 'key' | 'metaKey' | 'shiftKey'
  >,
  options?: { readonly platform?: HotkeyPlatform }
): boolean {
  const platform =
    options?.platform ?? (usesAppleDOMHotkeys() ? 'apple' : 'standard');
  const list = typeof spec === 'string' ? [spec] : spec;
  for (const item of list) {
    if (matchesSingleHotkey(item, event, platform)) return true;
  }
  return false;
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
  const formatted = list
    .map((combo) =>
      combo
        .split('+')
        .map((part) => {
          const low = part.trim().toLowerCase();
          if (low === 'mod') return platform === 'apple' ? 'Meta' : 'Control';
          if (low === 'ctrl' || low === 'control') return 'Control';
          if (low === 'meta' || low === 'cmd') return 'Meta';
          if (low === 'alt' || low === 'opt') return 'Alt';
          if (low === 'shift') return 'Shift';
          if (low === ' ') return 'Space';
          return part.trim().length === 1
            ? part.trim().toUpperCase()
            : part.trim();
        })
        .join('+')
    )
    .filter(Boolean);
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
