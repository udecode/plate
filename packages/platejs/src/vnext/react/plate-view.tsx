import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import type { Editor, ElementNode, NodeKey, Path } from '../core';
import {
  type DOMSpec,
  type HighlightRange,
  mountEditor,
  type MountedEditorHandle,
  type MountEditorOptions,
  type WidgetHoleInfo,
} from '../dom';
import { useEditor } from './context';
import { getBoundWidgetByType, type WidgetComponentProps } from './widgets';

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
  readonly spellCheck?: boolean;
  readonly virtualize?: boolean;
  readonly widgets?: Readonly<
    Record<string, React.ComponentType<WidgetComponentProps<any>>>
  >;
}

function PortalSlotInner({
  Component,
  editor,
  hole,
}: {
  readonly Component: React.ComponentType<WidgetComponentProps<any>>;
  readonly editor: Editor;
  readonly hole: WidgetHoleInfo;
}) {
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

const PortalSlot = React.memo(PortalSlotInner);
PortalSlot.displayName = 'PortalSlot';

/**
 * 4-lane DOM-first React view: mounts `mountEditor` once, never reconciles text
 * leaves in React, and renders arbitrary-depth NodeKey-keyed React.memo widget portals
 * into `contentDOM` holes with zero sibling rerenders during typing or scrolling.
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
  spellCheck,
  virtualize,
  widgets,
}: PlateViewProps): React.ReactElement {
  const editor = useEditor();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [holes, setHoles] = useState<ReadonlyMap<NodeKey, WidgetHoleInfo>>(
    () => new Map()
  );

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
    spellCheck,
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
    spellCheck,
  };

  const resolveWidgetComponent = (
    el: ElementNode
  ): React.ComponentType<WidgetComponentProps<any>> | undefined =>
    widgetsRef.current?.[el.type] ?? getBoundWidgetByType(el.type)?.component;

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
      readOnly,
      root,
      spellCheck: latest.spellCheck,
      virtualize,
      widgetHooks: {
        isWidgetElement: (el: ElementNode, _path: Path) =>
          resolveWidgetComponent(el) !== undefined,
        onSyncHoles: (nextHoles) => {
          setHoles((prev) => {
            if (prev.size === nextHoles.size) {
              let same = true;
              for (const [k, v] of nextHoles) {
                const p = prev.get(k);
                if (!p || p.container !== v.container || p.node !== v.node) {
                  same = false;
                  break;
                }
              }
              if (same) return prev;
            }
            return new Map(nextHoles);
          });
        },
      },
    });

    latest.onMounted?.(handle);
    return () => {
      optsRef.current.onMounted?.(null);
      handle.destroy();
    };
  }, [editor, readOnly, root, virtualize]);

  const portals: React.ReactElement[] = [];
  for (const [key, hole] of holes) {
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
    }),
    ...portals
  );
}
