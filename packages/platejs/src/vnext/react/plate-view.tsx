import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import {
  type Editor,
  type ElementNode,
  type NodeKey,
  type Path,
  pathEquals,
} from '../core';
import {
  type DOMSpec,
  type HighlightRange,
  mountEditor,
  type MountedEditorHandle,
  type MountEditorOptions,
  type WidgetHoleInfo,
} from '../dom';
import { useEditor } from './context';
import {
  hasAnyBoundWidgetInKit,
  resolveBoundWidgetInKit,
  type WidgetComponentProps,
} from './widgets';

export interface PlateViewProps {
  readonly attributes?: Readonly<Record<string, string | undefined>>;
  readonly autoFocus?: boolean;
  readonly className?: string;
  readonly decorations?: (editor: Editor) => readonly HighlightRange[];
  readonly domSpec?: DOMSpec;
  readonly onMounted?: (handle: MountedEditorHandle | null) => void;
  readonly onSemanticClick?: MountEditorOptions['onSemanticClick'];
  readonly placeholder?: string;
  readonly readOnly?: boolean;
  readonly root?: string;
  readonly scrollContainer?: HTMLElement | null;
  readonly spellCheck?: boolean;
  readonly viewportHeightPx?: number;
  readonly virtualize?: boolean;
  readonly widgets?: Readonly<
    Record<string, React.ComponentType<WidgetComponentProps<any>>>
  >;
}

interface PortalSlotProps {
  readonly Component: React.ComponentType<WidgetComponentProps<any>>;
  readonly editor: Editor;
  readonly hole: WidgetHoleInfo;
}

function PortalSlotInner({ Component, editor, hole }: PortalSlotProps) {
  return createPortal(
    React.createElement(Component, {
      contentDOM: hole.contentDOM,
      editor,
      node: hole.node,
      nodeKey: hole.key,
      path: hole.path,
    }),
    hole.container,
    String(hole.key)
  );
}

const PortalSlot = React.memo(
  PortalSlotInner,
  (prev, next) =>
    prev.Component === next.Component &&
    prev.editor === next.editor &&
    prev.hole.key === next.hole.key &&
    prev.hole.container === next.hole.container &&
    prev.hole.contentDOM === next.hole.contentDOM &&
    prev.hole.node === next.hole.node &&
    pathEquals(prev.hole.path, next.hole.path)
);
PortalSlot.displayName = 'PortalSlot';

/**
 * 4-lane DOM-first React view: mounts `mountEditor` once, never reconciles text
 * leaves in React, updates props reactively without remounting, and renders
 * arbitrary-depth NodeKey-keyed React.memo widget portals into `contentDOM` holes.
 */
export function PlateView({
  attributes,
  autoFocus,
  className,
  decorations,
  domSpec,
  onMounted,
  onSemanticClick,
  placeholder,
  readOnly,
  root,
  scrollContainer,
  spellCheck,
  viewportHeightPx,
  virtualize,
  widgets,
}: PlateViewProps): React.ReactElement {
  const editor = useEditor();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useRef<MountedEditorHandle | null>(null);
  const [holes, setHoles] = useState<{
    readonly editor: Editor;
    readonly map: ReadonlyMap<NodeKey, WidgetHoleInfo>;
  }>(() => ({ editor, map: new Map() }));

  const widgetsRef = useRef(widgets);
  widgetsRef.current = widgets;
  const optsRef = useRef({
    attributes,
    autoFocus,
    className,
    decorations,
    domSpec,
    onMounted,
    onSemanticClick,
    placeholder,
    readOnly,
    scrollContainer,
    spellCheck,
    viewportHeightPx,
  });
  optsRef.current = {
    attributes,
    autoFocus,
    className,
    decorations,
    domSpec,
    onMounted,
    onSemanticClick,
    placeholder,
    readOnly,
    scrollContainer,
    spellCheck,
    viewportHeightPx,
  };

  const resolveWidgetComponent = (
    el: ElementNode
  ): React.ComponentType<WidgetComponentProps<any>> | undefined =>
    widgetsRef.current?.[el.type] ??
    resolveBoundWidgetInKit(editor.kit, el.type)?.component;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;

    const latest = optsRef.current;
    const handle = mountEditor(host, editor, {
      attributes: latest.attributes,
      autoFocus: latest.autoFocus,
      className: latest.className,
      decorations: latest.decorations,
      domSpec: latest.domSpec,
      onSemanticClick: latest.onSemanticClick,
      placeholder: latest.placeholder,
      readOnly: latest.readOnly,
      root,
      scrollContainer: latest.scrollContainer ?? host,
      spellCheck: latest.spellCheck,
      viewportHeightPx: latest.viewportHeightPx,
      virtualize,
      widgetHooks: {
        hasWidgets: () => {
          const map = widgetsRef.current;
          if (map) {
            for (const key in map) {
              if (Object.hasOwn(map, key)) return true;
            }
          }
          return hasAnyBoundWidgetInKit(editor.kit);
        },
        isWidgetElement: (el: ElementNode, _path: Path) =>
          (widgetsRef.current?.[el.type] ??
            resolveBoundWidgetInKit(editor.kit, el.type)?.component) !==
          undefined,
        onSyncHoles: (nextHoles) => {
          setHoles((prevState) => {
            const prev =
              prevState.editor === editor ? prevState.map : new Map();
            if (prev.size === nextHoles.size && prevState.editor === editor) {
              let same = true;
              for (const [k, v] of nextHoles) {
                const p = prev.get(k);
                if (
                  !p ||
                  p.container !== v.container ||
                  p.contentDOM !== v.contentDOM ||
                  p.node !== v.node ||
                  !pathEquals(p.path, v.path)
                ) {
                  same = false;
                  break;
                }
              }
              if (same) return prevState;
            }
            // Reuse identical hole objects so React.memo skips unaffected sibling portals.
            const merged = new Map<NodeKey, WidgetHoleInfo>();
            for (const [k, v] of nextHoles) {
              const p = prev.get(k);
              if (
                p &&
                p.container === v.container &&
                p.contentDOM === v.contentDOM &&
                p.node === v.node &&
                pathEquals(p.path, v.path)
              ) {
                merged.set(k, p);
              } else {
                merged.set(k, v);
              }
            }
            return { editor, map: merged };
          });
        },
      },
    });

    handleRef.current = handle;
    latest.onMounted?.(handle);
    return () => {
      handleRef.current = null;
      optsRef.current.onMounted?.(null);
      handle.destroy();
    };
  }, [editor, root, scrollContainer, virtualize]);

  // Reactive prop updates without tearing down or remounting the DOM editor instance.
  useEffect(() => {
    handleRef.current?.updateOptions?.({
      attributes,
      className,
      decorations,
      onSemanticClick,
      placeholder,
      readOnly,
      spellCheck,
    });
  }, [
    attributes,
    className,
    decorations,
    onSemanticClick,
    placeholder,
    readOnly,
    spellCheck,
  ]);

  useEffect(() => {
    handleRef.current?.flush?.();
  }, [widgets]);

  const activeHoles = holes.editor === editor ? holes.map : new Map();
  const portals: React.ReactElement[] = [];
  for (const [key, hole] of activeHoles) {
    const Component = resolveWidgetComponent(hole.node);
    if (!Component) continue;
    portals.push(
      React.createElement(PortalSlot, {
        Component,
        editor,
        hole,
        key: String(key),
      })
    );
  }

  return React.createElement(
    React.Fragment,
    null,
    React.createElement('div', {
      'data-editor-view-host': root ?? 'main',
      ref: hostRef,
      style:
        virtualize && !scrollContainer
          ? {
              maxHeight: `${viewportHeightPx ?? 600}px`,
              overflowY: 'auto',
              position: 'relative',
            }
          : undefined,
    }),
    ...portals
  );
}
