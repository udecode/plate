import React from 'react';

import {
  getCompiledPlatePlugin,
  getPlateRuntime,
} from '../../internal/plugin/compilePlateModel';
import {
  NO_PLATE_MODEL_REVISION,
  PlateModelRevisionContext,
} from '../internal/plate-context';
import { usePlateModelRevision } from '../internal/usePlateModelRevision';
import type { AnyResolvedPlugin } from '../plugin/PlatePlugin';
import { useEditor } from '../stores';
import { ViewElementAttributesEffect } from './EditorRefEffect.internal';

function EditorRefEffectList() {
  const editor = useEditor();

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

function StandaloneEditorRefEffect() {
  const editor = useEditor();

  usePlateModelRevision(editor);

  return <EditorRefEffectList />;
}

export function EditorRefEffect() {
  const modelRevision = React.use(PlateModelRevisionContext);

  if (modelRevision === NO_PLATE_MODEL_REVISION) {
    return <StandaloneEditorRefEffect />;
  }

  return <EditorRefEffectList />;
}
