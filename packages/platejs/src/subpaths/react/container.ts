import React, {
  type HTMLAttributes,
  type Ref,
  type ReactElement,
  useContext,
  useState,
  useRef,
  useCallback,
  useEffect,
  createElement,
  Fragment,
} from 'react';

import {
  useOptionalEditor as useCoreOptionalEditor,
  useEditorKit,
  collectPluginSlotComponents,
} from '../../react';
import { FollowCaretContext } from '../../react/context';
import { EditorProviderContext } from './controller';
import {
  useLatestRef,
  getOrCreateDomRuntime,
  unwrapModelEditor,
  assignRef,
} from './dom-state';
import {
  type TrailingBlockPointerDown,
  captureTrailingBlockPointerDown,
  isEligibleTrailingBlockClick,
  isTrailingBlockScrollbarClick,
  tryFocusOrAppendTrailingBlockBelow,
} from './trailing-block';

/** Renders a layout wrapper container connected to the active editor kit. */
export function EditorContainer({
  children,
  className,
  ref,
  ...props
}: HTMLAttributes<HTMLDivElement> & {
  readonly ref?: Ref<HTMLDivElement>;
}): ReactElement {
  const providerCtx = useContext(EditorProviderContext);
  const rootEditor = useCoreOptionalEditor();
  const editor = providerCtx ? providerCtx.editor : rootEditor;
  useEditorKit(editor);
  const editorRef = useLatestRef(editor);
  const [containerNode, setContainerNode] = useState<HTMLDivElement | null>(
    null
  );
  const containerRef = useRef<HTMLDivElement | null>(null);
  const handleContainerRef = useCallback(
    (node: HTMLDivElement | null) => {
      containerRef.current = node;
      setContainerNode(node);
      if (editor) {
        getOrCreateDomRuntime(editor).containerRef.current = node;
        const model = unwrapModelEditor(editor);
        if (model !== editor) {
          getOrCreateDomRuntime(model).containerRef.current = node;
        }
      }
      assignRef(ref, node);
    },
    [editor, ref]
  );
  useEffect(() => {
    if (!containerNode || !editor?.kit.pluginsByKey.has('trailingBlock')) {
      return undefined;
    }
    let pointerDown: TrailingBlockPointerDown | null = null;
    const onPointerDownCapture = (event: PointerEvent) => {
      pointerDown = captureTrailingBlockPointerDown(event, containerNode);
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.defaultPrevented) {
        pointerDown = { eligible: false };
      }
    };
    const onClick = (event: MouseEvent) => {
      const down = pointerDown;
      pointerDown = null;
      const curEditor = editorRef.current;
      if (
        !curEditor ||
        !isEligibleTrailingBlockClick(down, event, containerNode) ||
        isTrailingBlockScrollbarClick(
          containerNode,
          event.clientX,
          event.clientY
        )
      ) {
        return;
      }
      tryFocusOrAppendTrailingBlockBelow(curEditor, event.clientY);
    };
    containerNode.addEventListener('pointerdown', onPointerDownCapture, true);
    containerNode.addEventListener('pointerdown', onPointerDown);
    containerNode.addEventListener('click', onClick);
    return () => {
      containerNode.removeEventListener(
        'pointerdown',
        onPointerDownCapture,
        true
      );
      containerNode.removeEventListener('pointerdown', onPointerDown);
      containerNode.removeEventListener('click', onClick);
    };
  }, [containerNode, editor, editorRef]);
  const beforeSlots = collectPluginSlotComponents(editor, 'beforeContainer');
  const afterSlots = collectPluginSlotComponents(editor, 'afterContainer');
  const containerEl = React.createElement(
    'div',
    {
      ...props,
      className,
      'data-editor-container': 'true',
      ref: handleContainerRef,
    },
    createElement(FollowCaretContext.Provider, { value: 'root' }, children)
  );
  if (beforeSlots.length === 0 && afterSlots.length === 0) {
    return containerEl;
  }
  return createElement(
    Fragment,
    null,
    ...beforeSlots.map(({ component: Comp, key }) =>
      React.createElement(Comp, { containerRef, key })
    ),
    containerEl,
    ...afterSlots.map(({ component: Comp, key }) =>
      React.createElement(Comp, { containerRef, key })
    )
  );
}
