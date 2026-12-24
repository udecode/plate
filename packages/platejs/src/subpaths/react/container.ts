import React, {
  createElement,
  Fragment,
  type HTMLAttributes,
  type ReactElement,
  type Ref,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';

import {
  collectPluginSlotComponents,
  useEditorKit,
  useOptionalEditor as useCoreOptionalEditor,
} from '../../react';
import { FollowCaretContext } from '../../react/context';
import { EditorProviderContext } from './controller';
import {
  assignRef,
  getOrCreateDomRuntime,
  unwrapModelEditor,
  useLatestRef,
} from './dom-state';
import {
  captureTrailingBlockPointerDown,
  isEligibleTrailingBlockClick,
  isTrailingBlockScrollbarClick,
  type TrailingBlockPointerDown,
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
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useCallback(
    (el: HTMLDivElement | null) => {
      containerRef.current = el;
      setNode(el);
      if (editor) {
        getOrCreateDomRuntime(editor).containerRef.current = el;
        const model = unwrapModelEditor(editor);
        if (model !== editor) {
          getOrCreateDomRuntime(model).containerRef.current = el;
        }
      }
      assignRef(ref, el);
    },
    [editor, ref]
  );

  useEffect(() => {
    if (!node) return undefined;
    const onFocus = (ev: FocusEvent) => {
      if (ev.target !== node) return;
      const from = ev.relatedTarget;
      if (from instanceof Node && node.contains(from)) return;
      const editable = node.querySelector<HTMLElement>(
        '[data-editor="true"][contenteditable="true"]'
      );
      editable?.focus({ preventScroll: true });
    };
    node.addEventListener('focus', onFocus);
    return () => node.removeEventListener('focus', onFocus);
  }, [node]);

  useEffect(() => {
    if (!node || !editor?.state.plugins.pluginKeys.has('trailingBlock')) {
      return undefined;
    }
    let down: TrailingBlockPointerDown | null = null;
    const ac = new AbortController();
    node.addEventListener(
      'pointerdown',
      (ev) => {
        down = captureTrailingBlockPointerDown(ev, node);
      },
      { capture: true, signal: ac.signal }
    );
    node.addEventListener(
      'pointerdown',
      (ev) => {
        if (ev.defaultPrevented) down = { eligible: false };
      },
      { signal: ac.signal }
    );
    node.addEventListener(
      'click',
      (ev) => {
        const prev = down;
        down = null;
        const ed = editorRef.current;
        if (
          ed &&
          isEligibleTrailingBlockClick(prev, ev, node) &&
          !isTrailingBlockScrollbarClick(node, ev.clientX, ev.clientY)
        ) {
          tryFocusOrAppendTrailingBlockBelow(ed, ev.clientY);
        }
      },
      { signal: ac.signal }
    );
    return () => ac.abort();
  }, [node, editor, editorRef]);

  const before = collectPluginSlotComponents(editor, 'beforeContainer');
  const after = collectPluginSlotComponents(editor, 'afterContainer');
  const el = React.createElement(
    'div',
    { ...props, className, 'data-editor-container': 'true', ref: handleRef },
    createElement(FollowCaretContext.Provider, { value: 'root' }, children)
  );
  return !before.length && !after.length
    ? el
    : createElement(
        Fragment,
        null,
        ...before.map(({ component: Comp, key }) =>
          React.createElement(Comp, { containerRef, key })
        ),
        el,
        ...after.map(({ component: Comp, key }) =>
          React.createElement(Comp, { containerRef, key })
        )
      );
}
