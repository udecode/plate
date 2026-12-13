import type { DecorationSlice } from '../decoration-source';
import type {
  ExternalTextChange,
  ExternalTextSelection,
  ExternalTextSelectionState,
} from '../external-text';
import { isImeKeyDown, isModifierOnlyKeyboardIntent } from './input-controller';

export const EMPTY = Object.freeze([]);

const DECORATIONS = new WeakMap<
  readonly DecorationSlice[],
  readonly DecorationSlice[]
>();

export const externalDecorations = (bucket: readonly DecorationSlice[]) => {
  if (bucket.length === 0) return EMPTY;
  let result = DECORATIONS.get(bucket);
  if (!result) {
    const isSelection = (decoration: DecorationSlice) =>
      'data-editor-view-selection' in decoration.attributes ||
      'data-editor-inactive-selection' in decoration.attributes;
    result = bucket.some(isSelection)
      ? Object.freeze(bucket.filter((decoration) => !isSelection(decoration)))
      : bucket;
    if (result.length === 0) result = EMPTY;
    DECORATIONS.set(bucket, result);
  }
  return result;
};

const NATIVE_KEYS = new Set([
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'Backspace',
  'Copy',
  'Cut',
  'Dead',
  'Delete',
  'End',
  'Home',
  'Insert',
  'PageDown',
  'PageUp',
  'Paste',
  'Process',
  'Redo',
  'Tab',
  'Undo',
  'Unidentified',
]);
const COMMAND_KEYS = new Set(['a', 'c', 'v', 'x', 'y', 'z']);
const COMMAND_CODES = new Set(['KeyA', 'KeyC', 'KeyV', 'KeyX', 'KeyY', 'KeyZ']);
const NAMED_KEY = /^[A-Z][\dA-Za-z]+$/;

export const isNativeTextKey = (event: KeyboardEvent, appleHost: boolean) => {
  const { code, ctrlKey, key, metaKey } = event;
  if (isImeKeyDown(event)) {
    return true;
  }
  if (typeof key !== 'string') {
    return false;
  }
  if (isModifierOnlyKeyboardIntent(event) || NATIVE_KEYS.has(key)) {
    return true;
  }
  // Apple binds Control chords to text commands, such as Control+K, by
  // physical key, so a non-Latin layout still counts.
  if (
    appleHost &&
    ctrlKey &&
    !metaKey &&
    (/^Key[A-Z]$/.test(code) || code === 'Quote' || key === 'Enter')
  ) {
    return true;
  }
  const command = ctrlKey || metaKey;
  if (key === 'Enter') return !command;
  if (NAMED_KEY.test(key)) return false;
  if (!command || (!metaKey && event.getModifierState('AltGraph'))) {
    return true;
  }
  if (/^[a-z]$/i.test(key)) return COMMAND_KEYS.has(key.toLowerCase());
  return COMMAND_CODES.has(code);
};

export const sameSelection = (
  a: ExternalTextSelectionState | null,
  b: ExternalTextSelectionState | null
) =>
  a === b ||
  !!(
    a &&
    b &&
    a.anchor === b.anchor &&
    a.focus === b.focus &&
    a.mode === b.mode
  );

export const sameChanges = (
  a: readonly ExternalTextChange[],
  b: readonly ExternalTextChange[]
) =>
  a.length === b.length &&
  a.every((change, index) => {
    const other = b[index];
    return (
      change.from === other.from &&
      change.to === other.to &&
      change.insert === other.insert
    );
  });

export const validSelection = (
  selection: ExternalTextSelection,
  length: number
) =>
  selection &&
  [selection.anchor, selection.focus].every(
    (offset) => Number.isSafeInteger(offset) && offset >= 0 && offset <= length
  );

export const normalizeChanges = (
  changes: readonly ExternalTextChange[],
  length: number
) => {
  const result: ExternalTextChange[] = [];
  let previousTo = 0;
  let afterLength = length;
  for (const change of changes) {
    if (
      !change ||
      !Number.isSafeInteger(change.from) ||
      !Number.isSafeInteger(change.to) ||
      change.from < previousTo ||
      change.to < change.from ||
      change.to > length ||
      typeof change.insert !== 'string'
    ) {
      return null;
    }
    previousTo = change.to;
    afterLength += change.insert.length - (change.to - change.from);
    if (change.from === change.to && change.insert.length === 0) continue;
    const previous = result.at(-1);
    if (previous?.to === change.from) {
      result[result.length - 1] = {
        from: previous.from,
        to: change.to,
        insert: previous.insert + change.insert,
      };
    } else {
      result.push({ from: change.from, to: change.to, insert: change.insert });
    }
  }
  return { changes: result, length: afterLength };
};
