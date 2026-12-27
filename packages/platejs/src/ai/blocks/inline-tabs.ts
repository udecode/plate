import { truncateSurrogateSafe } from './text-safety';

/** Plate element type identifier for an inline tab group container. */
export const INLINE_TAB_GROUP_TYPE = 'inline_tab_group';

/** Plate element type identifier for an individual tab panel inside a tab group. */
export const INLINE_TAB_ITEM_TYPE = 'inline_tab_item';

/** Maximum number of tabs permitted within a single inline tab group. */
export const INLINE_TABS_MAX_COUNT = 12;

function stripAsciiControlChars(value: string): string {
  let out = '';
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    if ((code >= 0 && code <= 0x1f) || code === 0x7f) continue;
    out += ch;
  }
  return out;
}

/** Checks whether another tab can be appended without exceeding the inline tab group limit. */
export function canAddInlineTab(currentCount: number): boolean {
  return (
    Number.isInteger(currentCount) &&
    currentCount >= 0 &&
    currentCount < INLINE_TABS_MAX_COUNT
  );
}

/** Computes the active tab index that remains focused after removing a tab. */
export function resolveSurvivingTabIndex(
  removedIndex: number,
  remainingCount: number
): number {
  if (!Number.isInteger(remainingCount) || remainingCount <= 0) return -1;
  if (!Number.isInteger(removedIndex) || removedIndex <= 0) return 0;
  return Math.min(removedIndex, remainingCount - 1);
}

/** Strips control characters and bounds an inline tab label with a numbered fallback. */
export function sanitizeInlineTabTitle(raw: string, fallbackIndex = 1): string {
  const cleaned =
    typeof raw === 'string' ? stripAsciiControlChars(raw).trim() : '';
  if (!cleaned) return `Tab ${Math.max(1, Math.floor(fallbackIndex))}`;
  return truncateSurrogateSafe(cleaned, 80);
}
