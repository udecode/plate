import React, {
  type HTMLAttributes,
  type ReactElement,
  type Ref,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

import { facet, trailingBlockClickFacet } from '../core';
import {
  collectPluginSlotComponents,
  FollowCaretContext,
  useEditorKit,
  useOptionalEditor as useCoreOptionalEditor,
} from './context';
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
  const editor = useCoreOptionalEditor();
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
    const ac = new AbortController();
    const { signal } = ac;
    node.addEventListener(
      'focus',
      (ev) => {
        if (
          ev.target === node &&
          !(ev.relatedTarget instanceof Node && node.contains(ev.relatedTarget))
        ) {
          node
            .querySelector<HTMLElement>(
              '[data-editor="true"][contenteditable="true"]'
            )
            ?.focus({ preventScroll: true });
        }
      },
      { signal }
    );
    const trailingClick = editor
      ? facet(editor, trailingBlockClickFacet)
      : undefined;
    if (trailingClick) {
      let down: TrailingBlockPointerDown | null = null;
      node.addEventListener(
        'pointerdown',
        (ev) => {
          down = captureTrailingBlockPointerDown(ev, node);
        },
        { capture: true, signal }
      );
      node.addEventListener(
        'pointerdown',
        (ev) => {
          if (ev.defaultPrevented) down = { eligible: false };
        },
        { signal }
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
            trailingClick(ed, ev.clientY);
          }
        },
        { signal }
      );
    }
    return () => ac.abort();
  }, [editor, editorRef, node]);

  const before = collectPluginSlotComponents(editor, 'beforeContainer');
  const after = collectPluginSlotComponents(editor, 'afterContainer');
  const el = (
    <div
      {...props}
      className={className}
      data-editor-container="true"
      ref={handleRef}
    >
      <FollowCaretContext.Provider value="root">
        {children}
      </FollowCaretContext.Provider>
    </div>
  );
  if (!before.length && !after.length) return el;
  return (
    <>
      {before.map(({ component: Comp, key }) => (
        <Comp containerRef={containerRef} key={key} />
      ))}
      {el}
      {after.map(({ component: Comp, key }) => (
        <Comp containerRef={containerRef} key={key} />
      ))}
    </>
  );
}
