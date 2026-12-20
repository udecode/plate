import React, { useMemo, useEffect } from 'react';

import type { Editor, Path } from '../core';
import { createCoreEditorView, reviveEditorView } from '../view/editor-view';
import { EditorContext, getEditorPresentation } from './context';
import type {
  ContentRootSlotOptions,
  PlateViewProps,
  PlateViewRenderersContextValue,
} from './plate-view-shared';

export function NestedContentRootSlot({
  attrs,
  editor,
  inheritedRenderers,
  ownerPath,
  ownerRoot,
  rootKey,
  PlateViewComponent,
  rootOpts,
  slotName,
}: {
  readonly attrs: Record<string, string | undefined>;
  readonly editor: Editor;
  readonly inheritedRenderers: PlateViewRenderersContextValue;
  readonly ownerPath?: Path;
  readonly ownerRoot?: string;
  readonly rootKey: string;
  readonly PlateViewComponent: React.ComponentType<PlateViewProps>;
  readonly rootOpts?: ContentRootSlotOptions;
  readonly slotName: string;
}): React.ReactElement {
  const rootView = useMemo(
    () =>
      createCoreEditorView(editor, {
        root: rootKey,
        readOnly: rootOpts?.readOnly,
      }),
    [editor, rootKey, rootOpts?.readOnly]
  );
  useEffect(() => {
    reviveEditorView(rootView);
    return () => rootView.destroy();
  }, [rootView]);

  const viewEl = React.createElement(
    EditorContext.Provider,
    { value: rootView },
    React.createElement(PlateViewComponent, {
      ...inheritedRenderers.drivers,
      attributes: Object.keys(attrs).length > 0 ? attrs : undefined,
      autoFocus: rootOpts?.autoFocus,
      className: rootOpts?.className,
      isNestedContentRoot: true,
      key: `root-${slotName}`,
      nodeSelectionFocus: rootOpts?.nodeSelectionFocus,
      placeholder: rootOpts?.placeholder,
      readOnly: rootOpts?.readOnly,
      renderElement: inheritedRenderers.renderElement,
      renderLeaf: inheritedRenderers.renderLeaf,
      renderPlaceholder: inheritedRenderers.renderPlaceholder,
      renderText: inheritedRenderers.renderText,
      renderUnknownElement: inheritedRenderers.renderUnknownElement,
      renderVoid: inheritedRenderers.renderVoid,
      root: rootKey,
      tabIndex: rootOpts?.tabIndex,
      viewport: rootOpts?.viewport,
      widgets: inheritedRenderers.widgets,
    })
  );
  return React.createElement(
    'div',
    {
      contentEditable: false,
      'data-editor-content-root-key': rootKey,
      ...(ownerPath
        ? { 'data-editor-content-root-owner-path': ownerPath.join(',') }
        : {}),
      'data-editor-content-root-owner-root': ownerRoot ?? 'main',
      'data-editor-content-root-slot': slotName,
      onMouseDown: (event: React.MouseEvent) => {
        if (event.target === event.currentTarget && !event.defaultPrevented) {
          getEditorPresentation(rootView)?.markNestedUsed(rootView, true);
        }
      },
      key: `slot-${slotName}`,
      suppressContentEditableWarning: true,
    },
    viewEl
  );
}
