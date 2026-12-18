import { failInvariant } from './fail-invariant';

export type HotkeyPlatform = 'apple' | 'other' | 'windows';

export type HotkeyMatchOptions = {
  ignoreModifiers?: boolean;
  platform?: HotkeyPlatform;
};

export type HotkeySpec = readonly string[] | string;

export type KeyboardEventLike = {
  altKey?: boolean;
  code?: string;
  ctrlKey?: boolean;
  getModifierState?: (key: 'AltGraph') => boolean;
  key: string;
  metaKey?: boolean;
  shiftKey?: boolean;
};

export type HotkeyMatcher = (event: KeyboardEventLike) => boolean;

type ModifierKey = 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey';

type ModifierExpectation = boolean | 'any';

type CompiledHotkey = {
  altKey: ModifierExpectation;
  ctrlKey: ModifierExpectation;
  key: string;
  metaKey: ModifierExpectation;
  shiftKey: ModifierExpectation;
};

const MODIFIER_KEYS: Record<ModifierKey, string> = {
  altKey: 'Alt',
  ctrlKey: 'Control',
  metaKey: 'Meta',
  shiftKey: 'Shift',
};

const KEY_TOKEN_NAMES: Record<string, string> = {
  add: '+',
  backspace: 'Backspace',
  break: 'Pause',
  capslock: 'CapsLock',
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
  pause: 'Pause',
  return: 'Enter',
  right: 'ArrowRight',
  space: ' ',
  spacebar: ' ',
  tab: 'Tab',
  up: 'ArrowUp',
};

const MODIFIER_TOKEN_NAMES: Record<string, ModifierKey | 'mod'> = {
  alt: 'altKey',
  cmd: 'metaKey',
  command: 'metaKey',
  control: 'ctrlKey',
  ctrl: 'ctrlKey',
  ctl: 'ctrlKey',
  meta: 'metaKey',
  mod: 'mod',
  opt: 'altKey',
  option: 'altKey',
  shift: 'shiftKey',
  win: 'metaKey',
  windows: 'metaKey',
};

const SINGLE_LETTER_RE = /^[a-z]$/i;
const SINGLE_DIGIT_RE = /^\d$/;

const isApplePlatform = (platform: HotkeyPlatform | undefined) =>
  platform === 'apple';

const resolveModifier = (
  value: string,
  options?: HotkeyMatchOptions
): ModifierKey | undefined => {
  const modifier = MODIFIER_TOKEN_NAMES[value];

  if (!modifier) return undefined;
  if (modifier === 'mod') {
    return isApplePlatform(options?.platform) ? 'metaKey' : 'ctrlKey';
  }

  return modifier;
};

const normalizeKey = (value: string) => {
  const lower = value.toLowerCase();

  return KEY_TOKEN_NAMES[lower] ?? value;
};

const COMPILED_HOTKEY_CACHE_APPLE = new Map<string, CompiledHotkey>();
const COMPILED_HOTKEY_CACHE_OTHER = new Map<string, CompiledHotkey>();

const compileHotkey = (
  hotkey: string,
  options?: HotkeyMatchOptions
): CompiledHotkey => {
  const cache = isApplePlatform(options?.platform)
    ? COMPILED_HOTKEY_CACHE_APPLE
    : COMPILED_HOTKEY_CACHE_OTHER;
  const cached = cache.get(hotkey);

  if (cached) return cached;

  const parts = hotkey.replaceAll('++', '+add').split('+');
  const requiredModifierKeys: string[] = [];
  const compiled: CompiledHotkey = {
    altKey: false,
    ctrlKey: false,
    key: '',
    metaKey: false,
    shiftKey: false,
  };

  for (const rawPart of parts) {
    const optional = rawPart.endsWith('?') && rawPart.length > 1;
    const part = optional ? rawPart.slice(0, -1) : rawPart;
    const lower = part.toLowerCase();
    const modifier = resolveModifier(lower, options);

    if (modifier) {
      compiled[modifier] = optional ? 'any' : true;
      if (!optional) {
        requiredModifierKeys.push(MODIFIER_KEYS[modifier]);
      }
      continue;
    }

    if (optional) {
      throw new TypeError(
        `Optional hotkey keys are not supported: "${rawPart}"`
      );
    }

    if (parts.length > 1 && rawPart !== parts.at(-1)) {
      throw new TypeError(`Unknown modifier: "${part}"`);
    }

    if (compiled.key) {
      throw new TypeError(`Hotkey contains more than one key: "${hotkey}"`);
    }

    compiled.key = normalizeKey(part);
  }

  if (!compiled.key) {
    if (requiredModifierKeys.length === 1 && parts.length === 1) {
      compiled.key =
        requiredModifierKeys[0] ??
        failInvariant('Expected value to be defined');
      if (cache.size < 512) cache.set(hotkey, compiled);
      return compiled;
    }

    throw new TypeError(`Hotkey is missing a key: "${hotkey}"`);
  }

  if (cache.size < 512) cache.set(hotkey, compiled);

  return compiled;
};

const compileHotkeys = (hotkey: HotkeySpec, options?: HotkeyMatchOptions) =>
  (Array.isArray(hotkey) ? hotkey : [hotkey]).map((value) =>
    compileHotkey(value, options)
  );

const ARIA_MODIFIER_ORDER: readonly ModifierKey[] = [
  'ctrlKey',
  'altKey',
  'shiftKey',
  'metaKey',
];

const ARIA_NAMED_KEYS = new Map(
  Object.values(KEY_TOKEN_NAMES)
    .filter((name) => name.length > 1 && name !== 'CapsLock')
    .map((name) => [name.toLowerCase(), name])
);

const ARIA_CODE_KEYS: Record<string, string> = {
  backquote: '`',
  backslash: '\\',
  bracketleft: '[',
  bracketright: ']',
  comma: ',',
  equal: '=',
  minus: '-',
  period: '.',
  quote: "'",
  semicolon: ';',
  slash: '/',
};

const ARIA_LETTER_OR_DIGIT_CODE_RE = /^(?:key([a-z])|digit(\d))$/;
const ARIA_FUNCTION_KEY_RE = /^f(?:[1-9]|1\d|2[0-4])$/;

const expandOptionalModifiers = (compiled: CompiledHotkey) => {
  let combos = [compiled];

  for (const modifier of ARIA_MODIFIER_ORDER) {
    combos = combos.flatMap((combo) =>
      combo[modifier] === 'any'
        ? [
            { ...combo, [modifier]: false },
            { ...combo, [modifier]: true },
          ]
        : [combo]
    );
  }

  return combos;
};

const ariaKeyName = (
  key: string,
  {
    appleBareOption,
    appleOption,
  }: { appleBareOption: boolean; appleOption: boolean }
) => {
  if (SINGLE_LETTER_RE.test(key)) {
    return appleBareOption ? undefined : key.toUpperCase();
  }
  if (key === ' ') {
    return appleOption ? undefined : 'Space';
  }

  const lower = key.toLowerCase();
  const code = ARIA_LETTER_OR_DIGIT_CODE_RE.exec(lower);

  if (code) {
    return (code[1] ?? code[2])?.toUpperCase();
  }
  if (ARIA_FUNCTION_KEY_RE.test(lower)) {
    return lower.toUpperCase();
  }

  return ARIA_NAMED_KEYS.get(lower) ?? ARIA_CODE_KEYS[lower];
};

/**
 * Names the combos of a hotkey the way the `aria-keyshortcuts` attribute does,
 * such as `Control+Shift+X`, joined by spaces. Each name is a combo the hotkey
 * matcher matches on a US layout for `platform`. A combo whose key is a literal
 * digit or punctuation character, a letter with bare Option on Apple, or Space
 * with Option on Apple gets no name. To name a digit, punctuation, or bare
 * Option key, write its code, such as `digit1` or `keyi`.
 * Returns `undefined` when no combo has a name, and throws the matcher's
 * `TypeError` for a hotkey it rejects.
 */
export const ariaKeyShortcuts = (
  hotkey: HotkeySpec,
  options: { platform: HotkeyPlatform }
): string | undefined => {
  const apple = isApplePlatform(options.platform);
  const names = new Set<string>();

  for (const combo of compileHotkeys(hotkey, options).flatMap(
    expandOptionalModifiers
  )) {
    const appleOption = apple && combo.altKey === true;
    const key = ariaKeyName(combo.key, {
      appleBareOption:
        appleOption && combo.metaKey !== true && combo.ctrlKey !== true,
      appleOption,
    });

    if (key) {
      names.add(
        [
          ...ARIA_MODIFIER_ORDER.filter(
            (modifier) => combo[modifier] === true
          ).map((modifier) => MODIFIER_KEYS[modifier]),
          key,
        ].join('+')
      );
    }
  }

  return names.size > 0 ? [...names].join(' ') : undefined;
};

const matchModifier = (
  event: KeyboardEventLike,
  key: ModifierKey,
  expected: ModifierExpectation
) => expected === 'any' || Boolean(event[key]) === expected;

const isAscii = (value: string) =>
  value.length === 1 && value.charCodeAt(0) <= 127;

const isSingleLetter = (value: string) => SINGLE_LETTER_RE.test(value);

const matchKey = (event: KeyboardEventLike, expectedKey: string) => {
  const actualKey = event.key;
  const expectedLower = expectedKey.toLowerCase();

  if (
    typeof actualKey === 'string' &&
    actualKey.toLowerCase() === expectedLower
  ) {
    return true;
  }

  if (event.code?.toLowerCase() === expectedLower) return true;
  if (!isSingleLetter(expectedKey)) return false;
  if (typeof actualKey === 'string' && isAscii(actualKey)) return false;

  return event.code === `Key${expectedKey.toUpperCase()}`;
};

const isAltGraphEvent = (event: KeyboardEventLike) =>
  typeof event.getModifierState === 'function' &&
  event.getModifierState('AltGraph');

// Command, or Control without AltGr, types nothing, yet Shift, Option or the
// layout still names the digit key by another character, such as ')' or '&'.
const matchDigitCode = (event: KeyboardEventLike, expectedKey: string) =>
  SINGLE_DIGIT_RE.test(expectedKey) &&
  Boolean(
    event.metaKey || (event.ctrlKey && !event.altKey && !isAltGraphEvent(event))
  ) &&
  (typeof event.key !== 'string' || !SINGLE_DIGIT_RE.test(event.key)) &&
  event.code === `Digit${expectedKey}`;

// On Apple, Safari reports ASCII non-letters such as '^' or '~' for
// Command+Option+letter and Control+Option+letter chords.
const matchAppleOptionLetterCode = (
  event: KeyboardEventLike,
  expectedKey: string,
  platform: HotkeyPlatform
) =>
  isApplePlatform(platform) &&
  isSingleLetter(expectedKey) &&
  Boolean(event.altKey && (event.metaKey || event.ctrlKey)) &&
  typeof event.key === 'string' &&
  isAscii(event.key) &&
  !isSingleLetter(event.key) &&
  event.code === `Key${expectedKey.toUpperCase()}`;

const matchHotkey = (
  compiled: CompiledHotkey,
  event: KeyboardEventLike,
  ignoreModifiers: boolean,
  platform: HotkeyPlatform
) => {
  if (typeof event.key !== 'string' && typeof event.code !== 'string') {
    return false;
  }

  if (ignoreModifiers) {
    return matchKey(event, compiled.key);
  }

  if (
    compiled.altKey === true &&
    compiled.ctrlKey === true &&
    isAltGraphEvent(event)
  ) {
    return false;
  }

  return (
    matchModifier(event, 'altKey', compiled.altKey) &&
    matchModifier(event, 'ctrlKey', compiled.ctrlKey) &&
    matchModifier(event, 'metaKey', compiled.metaKey) &&
    matchModifier(event, 'shiftKey', compiled.shiftKey) &&
    (matchKey(event, compiled.key) ||
      matchDigitCode(event, compiled.key) ||
      matchAppleOptionLetterCode(event, compiled.key, platform))
  );
};

export const snapshotHotkeyOptions = (
  options?: HotkeyMatchOptions
): Required<HotkeyMatchOptions> => ({
  ignoreModifiers: Boolean(options?.ignoreModifiers),
  platform: isApplePlatform(options?.platform) ? 'apple' : 'other',
});

/** @internal */
export const createCompiledHotkeyMatcher = (
  hotkey: HotkeySpec,
  options?: HotkeyMatchOptions
): HotkeyMatcher => {
  const { ignoreModifiers, platform } = snapshotHotkeyOptions(options);
  const compiled = compileHotkeys(hotkey, { platform });

  return (event: KeyboardEventLike) =>
    compiled.some((entry) =>
      matchHotkey(entry, event, ignoreModifiers, platform)
    );
};
