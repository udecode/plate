import React, { useEffect, useLayoutEffect, useMemo, useRef } from 'react';

import type { Editor, Path } from '../../../core';
import { EDITOR_PRESENTATIONS } from '../../../core/presentation-bindings';
import { createView, reviveEditorView } from '../../../core/scope';
import { peerViews } from '../../../dom/options';
import { registerMountedRootEditable } from '../../../dom/roots/state';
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
  resolveNodeSelectionFocusElement,
} from '../../../react/plate-view-shared';
import { registerFullPlateView } from '../../../react/view-facet-kind';
import type { MountedView, ViewFeature } from '../../../react/view-features';
import {
  attachViewInteractions,
  createIsTargetWithinEditable,
} from '../../../react/view-interactions';
import { attachCrossRootController } from './coordinator';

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
      createView(editor, {
        readOnly: rootOpts?.readOnly,
        root: rootKey,
      }),
    [editor, rootKey, rootOpts?.readOnly]
  );
  useEffect(() => {
    reviveEditorView(rootView);
    return () => rootView.destroy();
  }, [rootView]);
  const presentationStore = useEditorPresentation();
  bindEditorPresentation(rootView, presentationStore, true);
  useLayoutEffect(() => {
    bindEditorPresentation(rootView, presentationStore, true);
    return () => {
      if (
        presentationStore &&
        EDITOR_PRESENTATIONS.get(rootView) === presentationStore
      ) {
        EDITOR_PRESENTATIONS.delete(rootView);
      }
    };
  }, [presentationStore, rootView]);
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
      attributes: Object.keys(attrs).length > 0 ? attrs : undefined,
      autoFocus: rootOpts?.autoFocus,
      className: rootOpts?.className,
      domSpec: inheritedRenderers.domSpec,
      editableRef,
      isNestedContentRoot: true,
      key: `root-${slotName}`,
      nodeSelectionFocus: rootOpts?.nodeSelectionFocus,
      placeholder: rootOpts?.placeholder,
      readOnly: rootOpts?.readOnly,
      renderPlaceholder: inheritedRenderers.renderPlaceholder,
      root: rootKey,
      tabIndex: rootOpts?.tabIndex,
      unknownWidget: inheritedRenderers.unknownWidget,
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
      key: `slot-${slotName}`,
      onMouseDown: (event: React.MouseEvent) => {
        if (event.target === event.currentTarget && !event.defaultPrevented) {
          getEditorPresentation(rootView)?.markNestedUsed(rootView, true);
        }
      },
      suppressContentEditableWarning: true,
    },
    viewEl
  );
}

const mountDefaultNestedRoots = (view: MountedView): (() => void) =>
  registerMountedRootEditable(view.editor, view.root ?? 'main', view.handle);

const attachNestedRoots = (ctx: any) => {
  const s = ctx.sharedCtx;
  const resolved = s
    ? {
        ...ctx,
        hadOwnFocus: () => s.hostState.hadOwnFocus,
        nested: Boolean(s.propsRef.current.isNestedContentRoot),
        nodeSelectionFocus: s.propsRef.current.nodeSelectionFocus,
        pointerDownInEditableRef: s.pointerDownInEditableRef,
        setSuppressProjectedSelChange: s.setSuppressProjectedSelChange,
      }
    : ctx;
  return attachCrossRootController({
    ...resolved,
    isTargetWithinThisEditable:
      resolved.isTargetWithinThisEditable ??
      createIsTargetWithinEditable(resolved.handle.dom, () =>
        resolveNodeSelectionFocusElement(resolved.nodeSelectionFocus)
      ),
  });
};

const DEFAULT_NESTED_ROOTS_MOUNT_OPTIONS = Object.freeze({
  interactions: attachViewInteractions,
  nestedRoots: attachNestedRoots,
  ...peerViews(),
  rootComponent: NestedContentRootSlot,
});

/** Opt-in `ViewFeature` mounting child documents and coordinating native input across nested roots. */
export function nestedRoots(options?: {
  readonly onMount?: (view: MountedView) => (() => void) | void;
}): ViewFeature {
  registerFullPlateView();
  const onMount = options?.onMount;
  return {
    mount: onMount
      ? (view) => {
          const unreg = mountDefaultNestedRoots(view);
          const extra = onMount(view);
          return () => {
            extra?.();
            unreg();
          };
        }
      : mountDefaultNestedRoots,
    mountOptions: DEFAULT_NESTED_ROOTS_MOUNT_OPTIONS,
    name: 'nestedRoots',
    optionsKey: onMount ? 'onMount' : 'default',
  };
}
