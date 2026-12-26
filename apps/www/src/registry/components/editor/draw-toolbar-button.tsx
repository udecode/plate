'use client';

import {
  EraserIcon,
  HighlighterIcon,
  LassoIcon,
  PenToolIcon,
  ZapIcon,
} from 'lucide-react';
import {
  type Editor,
  getEditorRuntimeOwner,
  getPluginViewStore,
  hasPlugin,
} from 'platejs';
import { AuthoredPlugin, authoredView } from 'platejs/authored';
import type { InkBrush, InkBrushStyle, InkTool } from 'platejs/labs/ink';
import { InkPlugin, inkSetHidden, inkSetTool } from 'platejs/labs/ink/react';
import { useEditor, useEditorSelector, useViewStore } from 'platejs/react';
import * as React from 'react';

import { ToolbarButton } from '@/registry/components/editor/toolbar';

export type InkToolKind = 'eraser' | 'highlighter' | 'laser' | 'lasso' | 'pen';

/** The brush each Draw tool comes back with, shared by every view of one editor. */
export type InkBrushPrefs = Readonly<{
  eraserMode: 'partial' | 'stroke';
  eraserOnly: 'all' | 'highlighter';
  eraserSize: number;
  highlighter: InkBrush;
  laserColor: string;
  lastKind: InkToolKind;
  pen: InkBrush;
}>;

export const INK_PEN_STYLES = [
  { label: 'Solid', value: 'solid' },
  { label: 'Fountain', value: 'fountain' },
  { label: 'Calligraphy', value: 'calligraphy' },
  { label: 'Pencil', value: 'pencil' },
  { label: 'Dashed', value: 'dashed' },
  { label: 'Dotted', value: 'dotted' },
] as const satisfies ReadonlyArray<{ label: string; value: InkBrushStyle }>;

/**
 * Okabe-Ito pen colors, which stay distinct under common color blindness.
 * `Ink` follows the text color, so it reads in light and dark themes.
 */
export const INK_PEN_COLORS = [
  { label: 'Ink', value: 'currentColor' },
  { label: 'Blue', value: '#0072b2' },
  { label: 'Vermilion', value: '#d55e00' },
  { label: 'Green', value: '#009e73' },
  { label: 'Purple', value: '#cc79a7' },
  { label: 'Orange', value: '#e69f00' },
] as const;

export const INK_HIGHLIGHT_COLORS = [
  { label: 'Yellow', value: '#facc15' },
  { label: 'Green', value: '#4ade80' },
  { label: 'Sky', value: '#38bdf8' },
  { label: 'Pink', value: '#f472b6' },
] as const;

export const INK_PEN_SIZES = [1.5, 2.5, 4] as const;
export const INK_HIGHLIGHT_SIZES = [12, 16, 22] as const;
export const INK_ERASER_SIZES = [12, 16, 24] as const;

const DEFAULT_PREFS: InkBrushPrefs = Object.freeze({
  eraserMode: 'stroke',
  eraserOnly: 'all',
  eraserSize: INK_ERASER_SIZES[1],
  highlighter: Object.freeze({
    color: INK_HIGHLIGHT_COLORS[0].value,
    opacity: 0.4,
    size: INK_HIGHLIGHT_SIZES[1],
  }),
  laserColor: '#ef4444',
  lastKind: 'pen',
  pen: Object.freeze({
    color: INK_PEN_COLORS[0].value,
    opacity: 1,
    size: INK_PEN_SIZES[1],
  }),
});

type BrushEntry = { listeners: Set<() => void>; prefs: InkBrushPrefs };

const brushEntries = new WeakMap<object, BrushEntry>();

const brushEntry = (owner: object) => {
  let entry = brushEntries.get(owner);

  if (!entry) {
    entry = { listeners: new Set(), prefs: DEFAULT_PREFS };
    brushEntries.set(owner, entry);
  }

  return entry;
};

const sameBrush = (a: InkBrush, b: InkBrush) =>
  a.color === b.color &&
  a.opacity === b.opacity &&
  a.size === b.size &&
  (a.style ?? 'solid') === (b.style ?? 'solid');

const samePrefs = (a: InkBrushPrefs, b: InkBrushPrefs) =>
  a.eraserMode === b.eraserMode &&
  a.eraserOnly === b.eraserOnly &&
  a.eraserSize === b.eraserSize &&
  a.laserColor === b.laserColor &&
  a.lastKind === b.lastKind &&
  sameBrush(a.highlighter, b.highlighter) &&
  sameBrush(a.pen, b.pen);

/** Which dock tool `tool` is: a see-through brush is the highlighter. */
export const classifyInkToolKind = (tool: InkTool): InkToolKind => {
  if (tool.type === 'erase') return 'eraser';
  if (tool.type === 'laser') return 'laser';
  if (tool.type === 'lasso') return 'lasso';

  return tool.brush.opacity < 1 ? 'highlighter' : 'pen';
};

/** The Draw tool for `kind` with the brush `prefs` remembers for it. */
export const toolForInkKind = (
  prefs: InkBrushPrefs,
  kind: InkToolKind
): InkTool => {
  if (kind === 'eraser') {
    return {
      mode: prefs.eraserMode,
      only: prefs.eraserOnly,
      size: prefs.eraserSize,
      type: 'erase',
    };
  }
  if (kind === 'laser') return { color: prefs.laserColor, type: 'laser' };
  if (kind === 'lasso') return { type: 'lasso' };

  return { brush: prefs[kind], type: 'draw' };
};

const brushOwnerKey = (editor: Editor): Editor => {
  try {
    return getEditorRuntimeOwner(editor);
  } catch {
    return editor;
  }
};

/** The brush preferences of the editor `editor` belongs to. */
export const getInkBrushPrefs = (editor: Editor): InkBrushPrefs =>
  brushEntry(brushOwnerKey(editor)).prefs;

/** Replace the editor's brush preferences with what `update` returns. */
export const updateInkBrushPrefs = (
  editor: Editor,
  update: (prefs: InkBrushPrefs) => InkBrushPrefs
) => {
  const entry = brushEntry(brushOwnerKey(editor));
  const next = update(entry.prefs);

  if (samePrefs(next, entry.prefs)) return;

  entry.prefs = Object.freeze({
    ...next,
    highlighter: Object.freeze({ ...next.highlighter }),
    pen: Object.freeze({ ...next.pen }),
  });
  for (const listener of entry.listeners) listener();
};

const rememberTool = (editor: Editor, tool: InkTool) => {
  const kind = classifyInkToolKind(tool);

  updateInkBrushPrefs(editor, (prefs) => {
    if (tool.type === 'erase') {
      return {
        ...prefs,
        eraserMode: tool.mode ?? 'stroke',
        eraserOnly: tool.only ?? 'all',
        eraserSize: tool.size,
        lastKind: kind,
      };
    }
    if (tool.type === 'laser') {
      return {
        ...prefs,
        laserColor: tool.color ?? prefs.laserColor,
        lastKind: kind,
      };
    }
    if (tool.type === 'lasso') return { ...prefs, lastKind: kind };

    return kind === 'pen'
      ? { ...prefs, lastKind: kind, pen: tool.brush }
      : { ...prefs, highlighter: tool.brush, lastKind: kind };
  });
};

/**
 * Subscribe to the brush preferences of the current editor. A tool another
 * caller sets on this view through `setTool` becomes the remembered one.
 */
export function useInkBrushPrefs(): InkBrushPrefs {
  const editor = useEditor();
  const owner = brushOwnerKey(editor);
  const subscribe = React.useCallback(
    (listener: () => void) => {
      const entry = brushEntry(owner);

      entry.listeners.add(listener);

      return () => {
        entry.listeners.delete(listener);
      };
    },
    [owner]
  );
  const getSnapshot = React.useCallback(() => brushEntry(owner).prefs, [owner]);

  React.useEffect(() => {
    const tools = getPluginViewStore(editor, InkPlugin);
    const current = tools.get('tool');

    if (current) rememberTool(editor, current);

    return tools.subscribe((state, previous) => {
      if (state.tool && state.tool !== previous.tool) {
        rememberTool(editor, state.tool);
      }
    });
  }, [editor]);

  return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

const KIND_ICONS = {
  eraser: <EraserIcon />,
  highlighter: <HighlighterIcon />,
  laser: <ZapIcon />,
  lasso: <LassoIcon />,
  pen: <PenToolIcon />,
} as const;

export function DrawToolbarButton() {
  const editor = useEditor();

  if (!hasPlugin(editor, InkPlugin)) return null;

  return <DrawToolbarButtonInner />;
}

function DrawToolbarButtonInner() {
  const editor = useEditor();
  const prefs = useInkBrushPrefs();
  const tool = useViewStore(InkPlugin, (state) => state.tool);
  const hidden = useViewStore(InkPlugin, (state) => state.hidden);
  const disabled = useEditorSelector(
    (current) => {
      if (current.state.readOnly) return true;
      return (
        hasPlugin(current, AuthoredPlugin) && 'preview' in authoredView(current)
      );
    },
    { dependsOn: ['readOnly', 'authored'] }
  );
  const on = !disabled && tool !== null && !hidden;

  return (
    <ToolbarButton
      aria-label="Draw"
      disabled={disabled}
      onClick={() => {
        if (on) {
          inkSetTool(editor, null);

          return;
        }

        const latest = getInkBrushPrefs(editor);

        if (hidden) inkSetHidden(editor, false);
        inkSetTool(editor, toolForInkKind(latest, latest.lastKind));
      }}
      pressed={on}
      tooltip="Draw"
    >
      {KIND_ICONS[prefs.lastKind]}
    </ToolbarButton>
  );
}
