import React from 'react';

import { isAuthoredPreview } from '../../facade';
import { isEditOnly } from '../../internal/plugin/isEditOnlyDisabled';
import { useEditorContext } from '../internal/plite-components';
import { usePublishPlateRenderedAttributes } from '../internal/rendered-attributes';
import { useEditorReadOnly } from '../plite-react';
import { createPluginContext } from '../plugin/createPluginContext.internal';
import type { AnyResolvedPlugin } from '../plugin/PlatePlugin';
import { useEditor } from '../stores';
import { useEditorSelector } from '../stores/plate/useEditorSelector';

const viewElementAttributeHookIds = new WeakMap<object, number>();
let nextViewElementAttributeHookId = 0;

const getViewElementAttributeHookKey = (callback: object) => {
  const current = viewElementAttributeHookIds.get(callback);

  if (current !== undefined) return current;

  const next = nextViewElementAttributeHookId;

  nextViewElementAttributeHookId += 1;

  viewElementAttributeHookIds.set(callback, next);

  return next;
};

function ViewElementAttributesHookProgram({
  plugin,
  sourceOrder,
  useViewElementAttributes,
}: {
  plugin: AnyResolvedPlugin;
  sourceOrder: number;
  useViewElementAttributes: NonNullable<
    AnyResolvedPlugin['render']['useViewElementAttributes']
  >;
}) {
  const editor = useEditor();
  const view = useEditorContext();
  const entries = useViewElementAttributes(
    Object.create(createPluginContext(editor, plugin), {
      view: {
        configurable: true,
        enumerable: true,
        value: view,
        writable: true,
      },
    })
  );

  usePublishPlateRenderedAttributes(plugin.name, sourceOrder, entries);

  return null;
}

export function ViewElementAttributesEffect({
  plugin,
  sourceOrder,
}: {
  plugin: AnyResolvedPlugin;
  sourceOrder: number;
}) {
  const view = useEditorContext();
  const readOnly = useEditorReadOnly();
  const isPreview = useEditorSelector(view, () => isAuthoredPreview(view), {
    dependsOn: 'authored',
  });
  const { useViewElementAttributes } = plugin.render;

  if (
    !useViewElementAttributes ||
    isEditOnly(
      readOnly || isPreview || view.read.view.isBlocksReadOnly(),
      plugin,
      'render'
    )
  ) {
    return null;
  }

  return (
    <ViewElementAttributesHookProgram
      key={getViewElementAttributeHookKey(useViewElementAttributes)}
      plugin={plugin}
      sourceOrder={sourceOrder}
      useViewElementAttributes={useViewElementAttributes}
    />
  );
}
