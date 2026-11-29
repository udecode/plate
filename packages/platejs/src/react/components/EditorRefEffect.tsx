import React from 'react';

import {
  getCompiledPlatePlugin,
  getPlateRuntime,
} from '../../internal/plugin/compilePlateModel';
import { usePlateModelRevision } from '../internal/usePlateModelRevision';
import type { AnyResolvedPlugin } from '../plugin/PlatePlugin';
import { useEditor } from '../stores';
import { ViewElementAttributesEffect } from './EditorRefEffect.internal';

export function EditorRefEffect() {
  const editor = useEditor();

  usePlateModelRevision(editor);

  return (
    <>
      {getPlateRuntime(editor).pluginCache.useViewElementAttributes.map(
        (name, sourceOrder) => {
          const plugin = getCompiledPlatePlugin(editor, name);

          if (!plugin) return null;

          return (
            <ViewElementAttributesEffect
              key={name}
              plugin={plugin as unknown as AnyResolvedPlugin}
              sourceOrder={sourceOrder}
            />
          );
        }
      )}
    </>
  );
}
