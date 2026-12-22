import React, { useMemo, useEffect, useLayoutEffect, useRef } from 'react';

import type { Editor, Path } from '../../../core';
import {
  createCoreEditorView,
  createCoreViewFromOptions,
  reviveEditorView,
} from '../../../core/scope';
import { registerViewFactory } from '../../../core/service-registry';
import { peerViews } from '../../../dom/options';
import {
  bindEditorPresentation,
  EditorContext,
  getEditorPresentation,
  useEditorPresentation,
} from '../../../react/context';
import {
  type ContentRootSlotOptions,
  type PlateViewProps,
  type PlateViewRenderersContextValue,
  type PlateViewStage,
  resolveNodeSelectionFocusElement,
} from '../../../react/plate-view-shared';
import { attachCrossRootController } from './coordinator';
import {
  attachViewInteractions,
  createIsTargetWithinEditable,
} from './view-interactions';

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
  const presentationStore = useEditorPresentation();
  if (presentationStore) bindEditorPresentation(rootView, presentationStore);
  const editableRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!presentationStore || !rootKey) return undefined;
    const unregister = presentationStore.registerNested(rootView, rootKey);
    const el = editableRef.current;
    const ac = new AbortController();
    const track = ({ target }: Event) => {
      if (target instanceof Element && target.closest('[data-editor]') === el) {
        presentationStore.markNestedUsed(
          rootView,
          !target.closest('button,input,textarea,select,a[href]')
        );
      }
    };
    el?.addEventListener('focusin', track, { signal: ac.signal });
    el?.addEventListener('mousedown', track, { signal: ac.signal });
    return () => {
      unregister();
      ac.abort();
    };
  }, [presentationStore, rootKey, rootView]);

  const viewEl = React.createElement(
    EditorContext.Provider,
    { value: rootView },
    React.createElement(PlateViewComponent, {
      ...inheritedRenderers.drivers,
      domSpec: inheritedRenderers.domSpec,
      attributes: Object.keys(attrs).length > 0 ? attrs : undefined,
      autoFocus: rootOpts?.autoFocus,
      className: rootOpts?.className,
      editableRef,
      isNestedContentRoot: true,
      key: `root-${slotName}`,
      nodeSelectionFocus: rootOpts?.nodeSelectionFocus,
      placeholder: rootOpts?.placeholder,
      readOnly: rootOpts?.readOnly,
      renderPlaceholder: inheritedRenderers.renderPlaceholder,
      unknownWidget: inheritedRenderers.unknownWidget,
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

/** Mount child documents and coordinate native input across their editable roots. */
export function nestedRoots(): PlateViewStage {
  registerViewFactory(createCoreViewFromOptions, 1);
  return {
    view: {
      interactions: attachViewInteractions,
      nestedRoots: (ctx) =>
        attachCrossRootController({
          ...ctx,
          isTargetWithinThisEditable:
            ctx.isTargetWithinThisEditable ??
            createIsTargetWithinEditable(ctx.handle.dom, () =>
              resolveNodeSelectionFocusElement(
                (ctx as { nodeSelectionFocus?: any }).nodeSelectionFocus
              )
            ),
        }),
      ...peerViews(),
      rootComponent: NestedContentRootSlot,
    },
  };
}
