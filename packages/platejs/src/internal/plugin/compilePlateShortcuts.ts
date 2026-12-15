import {
  type HotkeySpec,
  usesAppleDOMHotkeys,
} from '../../dom/plite-dom.internal';
import { createCompiledHotkeyMatcher } from '../../facade';
import type { EditorShortcut } from '../../lib';

export type CompiledPlateShortcut = Readonly<{
  declarationIndex: number;
  handler: NonNullable<EditorShortcut['handler']>;
  id: string;
  match: (event: KeyboardEvent) => boolean;
  pluginIndex: number;
  priority: number;
  readOnly: boolean;
}>;

type PlateShortcutCompilerInput = Readonly<{
  declarationIndex: number;
  id: string;
  pluginIndex: number;
  shortcut: EditorShortcut;
}>;

const compileShortcutMatch = (keys: HotkeySpec) => {
  const matchOther = createCompiledHotkeyMatcher(keys, { platform: 'other' });
  let matchApple: ((event: KeyboardEvent) => boolean) | undefined;

  return (event: KeyboardEvent) =>
    usesAppleDOMHotkeys(event)
      ? (matchApple ??= createCompiledHotkeyMatcher(keys, {
          platform: 'apple',
        }))(event)
      : matchOther(event);
};

export const compilePlateShortcuts = (
  shortcuts: readonly PlateShortcutCompilerInput[]
): readonly CompiledPlateShortcut[] =>
  Object.freeze(
    shortcuts
      .flatMap(
        ({
          declarationIndex,
          id,
          pluginIndex,
          shortcut: { handler, keys, priority = 0, readOnly = false },
        }) => {
          if (!keys || !handler) return [];
          if (!Number.isFinite(priority)) {
            throw new TypeError(
              `Plate shortcut "${id}" priority must be a finite number.`
            );
          }

          return [
            Object.freeze({
              declarationIndex,
              handler,
              id,
              match: compileShortcutMatch(keys),
              pluginIndex,
              priority,
              readOnly: Boolean(readOnly),
            }),
          ];
        }
      )
      .sort(
        (left, right) =>
          right.priority - left.priority ||
          left.pluginIndex - right.pluginIndex ||
          left.declarationIndex - right.declarationIndex ||
          left.id.localeCompare(right.id)
      )
  );
