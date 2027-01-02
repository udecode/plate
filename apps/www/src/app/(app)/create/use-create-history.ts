'use client';

import * as React from 'react';

import {
  createPlateCreateConfig,
  getPlateCreatePath,
  type PlateCreateConfig,
} from '@/lib/plate-create';

import type { CreatePatch } from './customizer-rows';

const HOVER_SETTLE_MS = 50;
const MAX_HISTORY = 50;

const isRadiusLockedStyle = (style: PlateCreateConfig['style']) =>
  style === 'lyra' || style === 'sera';

/** Owns the picked config, its undo stack and URL, and the hover preview. */
export function useCreateHistory(initialConfig: PlateCreateConfig) {
  const [history, setHistory] = React.useState<{
    entries: PlateCreateConfig[];
    index: number;
  }>(() => ({ entries: [initialConfig], index: 0 }));
  const config = history.entries[history.index];
  const [override, setOverride] = React.useState<CreatePatch | null>(null);
  const [pickedMenuAccent, setPickedMenuAccent] = React.useState(
    initialConfig.menuAccent
  );
  const [pickedRadius, setPickedRadius] = React.useState<
    PlateCreateConfig['radius']
  >(
    isRadiusLockedStyle(initialConfig.style) ? 'default' : initialConfig.radius
  );
  const previewTimer = React.useRef<number | undefined>(undefined);
  const shown = React.useMemo(
    () =>
      override
        ? createPlateCreateConfig({
            ...config,
            menuAccent: pickedMenuAccent,
            radius: pickedRadius,
            ...override,
          })
        : config,
    [config, override, pickedMenuAccent, pickedRadius]
  );

  function pick(patch: CreatePatch) {
    const next = createPlateCreateConfig({
      ...config,
      menuAccent: pickedMenuAccent,
      radius: pickedRadius,
      ...patch,
    });

    if (patch.menuAccent) setPickedMenuAccent(patch.menuAccent);
    if (patch.radius && !(patch.style && isRadiusLockedStyle(patch.style))) {
      setPickedRadius(patch.radius);
    }
    setHistory((current) => {
      const prev = current.entries[current.index];

      if (JSON.stringify(prev) === JSON.stringify(next)) return current;

      const truncated = current.entries.slice(0, current.index + 1);
      const entries = [...truncated, next].slice(-MAX_HISTORY);

      return { entries, index: entries.length - 1 };
    });
    window.history.replaceState(null, '', getPlateCreatePath(next));
  }

  function step(offset: -1 | 1) {
    const canStep = ({ entries, index }: typeof history) =>
      index + offset >= 0 && index + offset < entries.length;

    if (!canStep(history)) return;

    const target = history.entries[history.index + offset];

    setHistory((current) =>
      canStep(current) ? { ...current, index: current.index + offset } : current
    );
    setPickedMenuAccent(target.menuAccent);
    if (!isRadiusLockedStyle(target.style)) setPickedRadius(target.radius);
    window.history.replaceState(null, '', getPlateCreatePath(target));
  }

  function preview(patch: CreatePatch) {
    window.clearTimeout(previewTimer.current);
    previewTimer.current = window.setTimeout(() => {
      setOverride((current) =>
        JSON.stringify(current) === JSON.stringify(patch) ? current : patch
      );
    }, HOVER_SETTLE_MS);
  }

  function endPreview() {
    window.clearTimeout(previewTimer.current);
    setOverride(null);
  }

  return {
    canRedo: history.index < history.entries.length - 1,
    canUndo: history.index > 0,
    config,
    endPreview,
    pick,
    preview,
    redo: () => step(1),
    shown,
    undo: () => step(-1),
  };
}
