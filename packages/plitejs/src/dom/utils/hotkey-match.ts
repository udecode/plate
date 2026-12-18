import {
  ariaKeyShortcuts,
  createCompiledHotkeyMatcher,
  type HotkeyMatcher,
  type HotkeyMatchOptions,
  type HotkeyPlatform,
  type HotkeySpec,
  type KeyboardEventLike,
  snapshotHotkeyOptions,
} from '../../internal/hotkey-matcher';
import { usesAppleDOMHotkeys } from './environment';

export {
  ariaKeyShortcuts,
  createCompiledHotkeyMatcher,
  type HotkeyMatchOptions,
  type HotkeyPlatform,
  type HotkeySpec,
  type KeyboardEventLike,
};

const MAX_MATCHER_CACHE_SIZE = 512;
const MATCHER_CACHE = new Map<string, HotkeyMatcher>();

const getCachedHotkeyMatcher = (
  hotkey: HotkeySpec,
  options?: HotkeyMatchOptions
) => {
  const snapshot = snapshotHotkeyOptions(options);
  const cacheKey = `${snapshot.platform}:${
    snapshot.ignoreModifiers
  }:${JSON.stringify(hotkey)}`;
  let matcher = MATCHER_CACHE.get(cacheKey);

  if (!matcher) {
    matcher = createCompiledHotkeyMatcher(hotkey, snapshot);
    if (MATCHER_CACHE.size >= MAX_MATCHER_CACHE_SIZE) {
      const oldestKey = MATCHER_CACHE.keys().next().value;

      if (oldestKey !== undefined) {
        MATCHER_CACHE.delete(oldestKey);
      }
    }
    MATCHER_CACHE.set(cacheKey, matcher);
  }

  return matcher;
};

const isKeyboardEventLike = (value: unknown): value is KeyboardEventLike =>
  typeof value === 'object' &&
  value !== null &&
  ('key' in value ||
    'code' in value ||
    'keyCode' in value ||
    'nativeEvent' in value ||
    typeof (value as { preventDefault?: unknown }).preventDefault ===
      'function');

export function isHotkey(hotkey: HotkeySpec, event: KeyboardEventLike): boolean;
export function isHotkey(
  hotkey: HotkeySpec,
  options: HotkeyMatchOptions,
  event: KeyboardEventLike
): boolean;
export function isHotkey(
  hotkey: HotkeySpec,
  optionsOrEvent?: HotkeyMatchOptions | KeyboardEventLike,
  event?: KeyboardEventLike
): boolean {
  const targetEvent = isKeyboardEventLike(optionsOrEvent)
    ? optionsOrEvent
    : event;
  const options = isKeyboardEventLike(optionsOrEvent)
    ? undefined
    : optionsOrEvent;

  if (!targetEvent) {
    throw new TypeError('isHotkey requires a keyboard event');
  }

  const rawPlatform = options?.platform;
  const matcher = getCachedHotkeyMatcher(hotkey, {
    ignoreModifiers: options?.ignoreModifiers,
    platform:
      rawPlatform ?? (usesAppleDOMHotkeys(targetEvent) ? 'apple' : 'other'),
  });

  return matcher(targetEvent);
}
