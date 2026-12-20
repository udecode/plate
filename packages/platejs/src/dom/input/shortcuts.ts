import { isString } from '../../core/plugin-utils';
import { usesAppleDOMHotkeys } from '../platform';

export const collectShortcutCombos = (
  editable: HTMLElement,
  event: KeyboardEvent
): readonly string[] => {
  const isApple = usesAppleDOMHotkeys(editable.ownerDocument);
  const keyCandidates: string[] = [];
  if (isString(event.key) && event.key.length > 0) {
    const rawKey =
      event.key === ' '
        ? 'space'
        : event.key.length === 1
          ? event.key.toLowerCase()
          : event.key;
    keyCandidates.push(rawKey);
    const lowerKey = rawKey.toLowerCase();
    if (lowerKey !== rawKey) keyCandidates.push(lowerKey);
  }
  if (event.code) {
    const lowerCode = event.code.toLowerCase();
    if (!keyCandidates.includes(lowerCode)) keyCandidates.push(lowerCode);
    if (lowerCode.startsWith('key') && lowerCode.length === 4) {
      const ch = lowerCode.slice(3);
      if (!keyCandidates.includes(ch)) keyCandidates.push(ch);
    }
  }
  const modCombos: string[][] = [];
  const pushMod = (head: string) => {
    const a = [head];
    if (event.altKey) a.push('Alt');
    if (event.shiftKey) a.push('Shift');
    modCombos.push(a);
  };
  const primaryMod = isApple ? event.metaKey : event.ctrlKey;
  const secondaryMod = isApple ? event.ctrlKey : event.metaKey;
  if (primaryMod && !secondaryMod) pushMod('Mod');
  const explicit: string[] = [];
  if (event.metaKey) explicit.push('Meta');
  if (event.ctrlKey) explicit.push('Ctrl');
  if (event.altKey) explicit.push('Alt');
  if (event.shiftKey) explicit.push('Shift');
  modCombos.push(explicit);
  if (!primaryMod && secondaryMod) pushMod('Mod');
  const out: string[] = [];
  for (const mods of modCombos) {
    for (const k of keyCandidates) {
      const combo = mods.length > 0 ? `${mods.join('+')}+${k}` : k;
      if (!out.includes(combo)) out.push(combo);
    }
  }
  return out;
};
