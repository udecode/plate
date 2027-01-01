import * as React from 'react';

import { inkMark, InkPlugin, inkShownMarks } from '..';
import { type Editor, getPluginViewStore } from '../../core';
import { mountedOf } from '../../dom';
import { isInkBrush } from '../lib/inkCodec.internal';
import type {
  InkDigitizedMode,
  InkRulerState,
  InkTool,
  InkViewState,
} from '../types';
import { freezeEditable } from './inkPage.internal';

export const inkStateOf = (editor: Editor) =>
  getPluginViewStore(editor, InkPlugin);
export const toolOf = (editor: Editor): InkTool | null => {
  const { hidden, tool } = inkStateOf(editor).get();
  return hidden || editor.readOnly ? null : tool;
};
export const useInkState = (editor: Editor): Readonly<InkViewState> => {
  const store = inkStateOf(editor);
  const read = () => store.get();
  return React.useSyncExternalStore(store.subscribe, read, read);
};

/** Whether a value is a tool. Callers without types can pass anything, such as a bare `'pen'`. */
const isInkTool = (value: unknown): value is InkTool => {
  const { brush, color, mode, only, size, type } = (value ?? {}) as Partial<
    Record<string, unknown>
  >;
  if (type === 'draw') return isInkBrush(brush);
  if (type === 'laser') {
    return color === undefined || (typeof color === 'string' && color !== '');
  }
  const isEraser =
    [undefined, 'partial', 'stroke'].includes(mode as string | undefined) &&
    [undefined, 'all', 'highlighter'].includes(only as string | undefined) &&
    Number(size) > 0 &&
    Number.isFinite(size);
  return type === 'lasso' || (type === 'erase' && isEraser);
};
const lastTools = new WeakMap<Editor, InkTool>();

/**
 * Takes an ink tool, or `null` to go back to the text. Returns `false` and
 * keeps the current one when the editor is read-only or it is not a tool.
 */
export const inkSetTool = (editor: Editor, tool: InkTool | null): boolean => {
  if (tool !== null && (editor.readOnly || !isInkTool(tool))) return false;
  const store = inkStateOf(editor);
  const { picked, tool: before } = store.get();
  if (before && tool && before.type !== tool.type) {
    lastTools.set(editor, before);
  }
  store.set({
    ...(picked.length > 0 && tool?.type !== 'lasso' && { picked: [] }),
    tool,
  });
  // An app can turn a tool on before its ink layer is there to say so.
  const host = mountedOf(editor)?.host;
  if (host) freezeEditable(host, toolOf(editor) !== null);
  return true;
};

/** Goes back to the tool before the current one, or between a pen and an eraser. */
export const inkToggleLastTool = (editor: Editor): boolean => {
  const { tool } = inkStateOf(editor).get();
  const last = lastTools.get(editor);
  return (
    tool !== null &&
    inkSetTool(
      editor,
      last && last.type !== tool.type
        ? last
        : tool.type === 'erase'
          ? {
              brush: { color: 'currentColor', opacity: 1, size: 2.5 },
              type: 'draw',
            }
          : { size: 12, type: 'erase' }
    )
  );
};
const show = (
  editor: Editor,
  patch: Partial<InkViewState>,
  isShown: (id: string) => boolean
) => {
  const store = inkStateOf(editor);
  const { picked } = store.get();
  const kept = picked.filter(isShown);
  store.set({ ...patch, ...(kept.length < picked.length && { picked: kept }) });
};

/** Sets whether marks that were dealt with are hidden, dimmed or shown as the others. */
export const inkSetDigitizedMode = (
  editor: Editor,
  digitizedMode: InkDigitizedMode
): void => {
  const open = new Set(inkShownMarks(editor).map(({ id }) => id));
  show(
    editor,
    { digitizedMode },
    (id) => digitizedMode !== 'hide' || open.has(id)
  );
};

/** Hides or shows all ink. */
export const inkSetHidden = (editor: Editor, hidden: boolean): void =>
  show(editor, { hidden }, () => !hidden);

/** Sets the authors whose marks are hidden. */
export const inkSetHiddenAuthors = (
  editor: Editor,
  authors: readonly string[]
): void => {
  const hiddenAuthors = [...new Set(authors)];
  show(editor, { hiddenAuthors }, (id) => {
    const mark = inkMark(editor, id);
    return !!mark && !hiddenAuthors.includes(mark.author);
  });
};

/** Hides the marks of an author, or shows them again. */
export const inkToggleAuthor = (editor: Editor, author: string): void => {
  const { hiddenAuthors } = inkStateOf(editor).get();
  inkSetHiddenAuthors(
    editor,
    hiddenAuthors.includes(author)
      ? hiddenAuthors.filter((each) => each !== author)
      : [...hiddenAuthors, author]
  );
};

/** Sets whether a finger draws, instead of scrolling. */
export const inkSetFingerDraws = (editor: Editor, fingerDraws: boolean): void =>
  inkStateOf(editor).set({ fingerDraws });

/** Sets which marks the lasso holds. */
export const inkSetPicked = (editor: Editor, ids: readonly string[]): void =>
  inkStateOf(editor).set({ picked: [...ids] });

/** Sets whether ink is on the printed page. */
export const inkSetPrintInk = (editor: Editor, printInk: boolean): void =>
  inkStateOf(editor).set({ printInk });

/** Moves, turns, shows or hides the ruler. Angles go from above -180 to 180 degrees. */
export const inkSetRuler = (
  editor: Editor,
  patch: Partial<InkRulerState>
): void => {
  const { ruler } = inkStateOf(editor).get();
  const { angle, x, y } = { ...ruler, ...patch };
  const tenths =
    1800 - ((((1800 - Math.round(angle * 10)) % 3600) + 3600) % 3600);
  inkStateOf(editor).set({
    ruler: {
      angle: Number.isFinite(angle) ? tenths / 10 : ruler.angle,
      visible: patch.visible ?? ruler.visible,
      x: Number.isFinite(x) ? x : ruler.x,
      y: Number.isFinite(y) ? y : ruler.y,
    },
  });
};
