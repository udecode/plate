'use client';

import * as React from 'react';

import {
  getPlateCreatePreviewPath,
  type PlateCreateConfig,
  readPlateCreateConfig,
} from '@/lib/plate-create';
import { getCreateShortcut } from '@/lib/plate-create-shortcuts';

import { ensureStyleLoaded, type PreviewTheme } from './create-preview-theme';

/**
 * Tells `/create` the picked editor is on screen, so it can lift its skeleton.
 * It answers each config too, because `/create` may hydrate after this frame.
 */
export function AnnounceShown() {
  React.useEffect(() => {
    if (window.parent === window) return undefined;

    const announce = () =>
      window.parent.postMessage(
        { type: 'plate-create-shown' },
        window.location.origin
      );
    const onMessage = (event: MessageEvent) => {
      if (
        event.source === window.parent &&
        event.data?.type === 'plate-create-config'
      ) {
        announce();
      }
    };

    window.addEventListener('message', onMessage);
    announce();

    return () => window.removeEventListener('message', onMessage);
  }, []);

  return null;
}

/**
 * Connects the preview frame to `/create`: takes each picked config, and sends
 * back the loaded theme and any shortcut pressed while the frame has focus.
 */
export function useCreatePreviewBridge({
  activeTheme,
  base,
  editor,
  onConfig,
}: {
  activeTheme: PreviewTheme | null;
  base: PlateCreateConfig['base'];
  editor: PlateCreateConfig['editor'];
  onConfig: (config: PlateCreateConfig) => void;
}) {
  React.useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (
        event.origin !== window.location.origin ||
        event.data?.type !== 'plate-create-config'
      ) {
        return;
      }

      const next = readPlateCreateConfig(event.data);
      const path = getPlateCreatePreviewPath(next);

      if (next.base !== base || next.editor !== editor) {
        window.location.replace(path);

        return;
      }

      ensureStyleLoaded(next.style);
      window.history.replaceState(null, '', path);
      onConfig(next);
    };

    window.addEventListener('message', onMessage);

    if (window.parent !== window) {
      window.parent.postMessage(
        { type: 'plate-create-ready' },
        window.location.origin
      );
    }

    return () => window.removeEventListener('message', onMessage);
  }, [base, editor, onConfig]);

  React.useEffect(() => {
    if (window.parent === window || !activeTheme) return;

    window.parent.postMessage(
      {
        preset: activeTheme.preset,
        theme: activeTheme,
        type: 'plate-create-theme',
      },
      window.location.origin
    );
  }, [activeTheme]);

  React.useEffect(() => {
    if (window.parent === window) return undefined;

    const onKeyDown = (event: KeyboardEvent) => {
      const action = getCreateShortcut(event);

      if (!action) return;

      event.preventDefault();
      window.parent.postMessage(
        { action, type: 'plate-create-shortcut' },
        window.location.origin
      );
    };

    document.addEventListener('keydown', onKeyDown);

    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);
}
