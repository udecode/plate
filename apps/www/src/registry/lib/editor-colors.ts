'use client';

import { type Color, convertColor, parseColor } from '@ui-sdk/react/color';
import type { Editor } from 'platejs/react';
import * as React from 'react';

const MAX_RECENT_COLORS = 10;
const CHANNEL_EPSILON = 0.004;
const ALPHA_EPSILON = 0.005;

export function parseSrgb(color: string): Color | null {
  const parsed = parseColor(color.trim());

  return parsed ? convertColor(parsed, 'srgb') : null;
}

/** Whether two CSS colors draw the same sRGB color, whatever their notation. */
export function sameColor(left: string, right: string) {
  const a = parseSrgb(left);
  const b = parseSrgb(right);

  if (!a || !b) return false;

  return (
    Math.abs((a.coords[0] ?? 0) - (b.coords[0] ?? 0)) <= CHANNEL_EPSILON &&
    Math.abs((a.coords[1] ?? 0) - (b.coords[1] ?? 0)) <= CHANNEL_EPSILON &&
    Math.abs((a.coords[2] ?? 0) - (b.coords[2] ?? 0)) <= CHANNEL_EPSILON &&
    Math.abs(a.alpha - b.alpha) <= ALPHA_EPSILON
  );
}

export function hasAlpha(color: string) {
  const parsed = parseColor(color.trim());

  return parsed ? parsed.alpha < 1 - ALPHA_EPSILON : false;
}

/** Drops unparseable and repeated colors, keeping the most recent first. */
export function normalizeRecentColors(colors: readonly string[]): string[] {
  const result: string[] = [];

  for (const color of colors) {
    const value = color.trim();

    if (result.length >= MAX_RECENT_COLORS) break;
    if (
      parseColor(value) !== null &&
      !result.some((recentColor) => sameColor(recentColor, value))
    ) {
      result.push(value);
    }
  }

  return result;
}

export type RecentEditorColorKind = 'background' | 'text';

type RecentTextColor = Readonly<{
  kind: RecentEditorColorKind;
  label: string;
  value: string;
}>;

type RecentColorStore = {
  entries: readonly RecentTextColor[];
  listeners: Set<() => void>;
};

const EMPTY_RECENT_COLORS: readonly RecentTextColor[] = [];
const recentColorStoresByEditor = new WeakMap<Editor, RecentColorStore>();

function getRecentColorStore(editor: Editor): RecentColorStore {
  let store = recentColorStoresByEditor.get(editor);

  if (!store) {
    store = { entries: EMPTY_RECENT_COLORS, listeners: new Set() };
    recentColorStoresByEditor.set(editor, store);
  }

  return store;
}

/**
 * Records a recently applied text or background color for all color pickers on
 * an editor. Pass the model editor, which every view of a document shares.
 */
export function recordRecentEditorColor(
  editor: Editor,
  entry: Readonly<{
    kind: RecentEditorColorKind;
    label?: string;
    value: string;
  }>
): readonly RecentTextColor[] {
  const value = entry.value.trim();

  if (parseColor(value) === null) {
    return (
      recentColorStoresByEditor.get(editor)?.entries ?? EMPTY_RECENT_COLORS
    );
  }

  const store = getRecentColorStore(editor);
  const normalized: RecentTextColor = {
    kind: entry.kind,
    label: entry.label ?? value,
    value,
  };
  const deduped = [
    normalized,
    ...store.entries.filter(
      (item) => !(item.kind === normalized.kind && sameColor(item.value, value))
    ),
  ];
  const counts = { background: 0, text: 0 };
  const next: RecentTextColor[] = [];

  for (const item of deduped) {
    if (counts[item.kind] >= MAX_RECENT_COLORS) continue;
    counts[item.kind] += 1;
    next.push(item);
  }

  store.entries = next;
  for (const listener of store.listeners) {
    listener();
  }

  return next;
}

export function useRecentEditorColors(
  editor: Editor
): readonly RecentTextColor[] {
  const subscribe = React.useCallback(
    (onStoreChange: () => void) => {
      const store = getRecentColorStore(editor);

      store.listeners.add(onStoreChange);

      return () => {
        store.listeners.delete(onStoreChange);
      };
    },
    [editor]
  );

  const getSnapshot = React.useCallback(
    () => recentColorStoresByEditor.get(editor)?.entries ?? EMPTY_RECENT_COLORS,
    [editor]
  );

  return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
