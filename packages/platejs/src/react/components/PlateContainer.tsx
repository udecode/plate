import React, { type HTMLAttributes } from 'react';

import { failInvariant } from '../../internal/failInvariant';
import {
  getCompiledPlatePlugin,
  getPlateRuntime,
} from '../../internal/plugin/compilePlateModel';
import { isEditOnly } from '../../internal/plugin/isEditOnlyDisabled';
import {
  PlateScopeContext,
  useAreaScope,
  usePlateScope,
  useScopeTarget,
} from '../internal/plate-context';
import { useIsomorphicLayoutEffect } from '../internal/react-helpers';
import {
  isPointDrag,
  isScrollbarClick,
  tryFocusOrAppendTrailingBlockBelow,
} from '../internal/trailingBlockClick.internal';
import { usePlateModelRevision } from '../internal/usePlateModelRevision';
import { useEditorScrollElementRef } from '../plite-react';
import { useEditorSelector } from '../stores/plate/useEditorSelector';

export const EditorContainer = ({
  children,
  ...props
}: HTMLAttributes<HTMLDivElement>) => {
  const area = useAreaScope(usePlateScope());
  const { containerRef, editor } =
    useScopeTarget(area) ??
    failInvariant('EditorContainer requires an active Plate editor.');
  const editorRef = React.useRef(editor);

  React.useInsertionEffect(() => {
    editorRef.current = editor;
  }, [editor]);

  usePlateModelRevision(editor);

  const readOnly = useEditorSelector(
    editor,
    (current) => current.read.view.isReadOnly(),
    { dependsOn: 'readOnly' }
  );

  const scrollElementRef = useEditorScrollElementRef(editor, {
    fallback: true,
  });
  const scrollRefRef = React.useRef(scrollElementRef);
  const attachedScrollRef = React.useRef<typeof scrollElementRef | null>(null);
  const detachClickRef = React.useRef<(() => void) | null>(null);

  React.useInsertionEffect(() => {
    scrollRefRef.current = scrollElementRef;
  }, [scrollElementRef]);

  const ref = React.useCallback(
    (node: HTMLDivElement | null) => {
      detachClickRef.current?.();
      detachClickRef.current = null;
      containerRef.current = node;
      if (node) {
        attachedScrollRef.current = scrollRefRef.current;
        scrollRefRef.current(node);

        let pointerDown: { x: number; y: number } | null = null;
        const onPointerDown = (event: PointerEvent) => {
          pointerDown =
            !event.defaultPrevented &&
            event.button === 0 &&
            event.target === node
              ? { x: event.clientX, y: event.clientY }
              : null;
        };
        const onClick = (event: MouseEvent) => {
          const down = pointerDown;
          pointerDown = null;

          if (
            event.defaultPrevented ||
            event.button !== 0 ||
            event.shiftKey ||
            event.metaKey ||
            event.ctrlKey ||
            event.altKey ||
            event.target !== node ||
            isPointDrag(down, { x: event.clientX, y: event.clientY }) ||
            isScrollbarClick(node, event.clientX, event.clientY)
          ) {
            return;
          }

          tryFocusOrAppendTrailingBlockBelow(editorRef.current, event.clientY);
        };

        node.addEventListener('pointerdown', onPointerDown);
        node.addEventListener('click', onClick);
        detachClickRef.current = () => {
          node.removeEventListener('pointerdown', onPointerDown);
          node.removeEventListener('click', onClick);
        };
      } else {
        attachedScrollRef.current?.(null);
        attachedScrollRef.current = null;
      }
    },
    [containerRef]
  );

  useIsomorphicLayoutEffect(() => {
    const node = containerRef.current;
    if (!node || attachedScrollRef.current === scrollElementRef) return;
    attachedScrollRef.current?.(null);
    attachedScrollRef.current = scrollElementRef;
    scrollElementRef(node);
  }, [containerRef, scrollElementRef]);

  let afterContainer: React.ReactNode = null;
  let beforeContainer: React.ReactNode = null;

  const mainContainer = (
    <div ref={ref} {...props}>
      <PlateScopeContext value={area}>{children}</PlateScopeContext>
    </div>
  );

  getPlateRuntime(editor).pluginCache.slots.beforeContainer.forEach((name) => {
    const plugin =
      getCompiledPlatePlugin(editor, name) ??
      failInvariant('Expected value to be defined');
    if (isEditOnly(readOnly, plugin, 'slots')) return;

    const BeforeContainer =
      plugin.slots.beforeContainer ??
      failInvariant('Expected value to be defined');

    beforeContainer = (
      <>
        {beforeContainer}
        <BeforeContainer containerRef={containerRef} />
      </>
    );
  });

  getPlateRuntime(editor).pluginCache.slots.afterContainer.forEach((name) => {
    const plugin =
      getCompiledPlatePlugin(editor, name) ??
      failInvariant('Expected value to be defined');
    if (isEditOnly(readOnly, plugin, 'slots')) return;

    const AfterContainer =
      plugin.slots.afterContainer ??
      failInvariant('Expected value to be defined');

    afterContainer = (
      <>
        {afterContainer}
        <AfterContainer containerRef={containerRef} />
      </>
    );
  });

  return (
    <>
      {beforeContainer}
      {mainContainer}
      {afterContainer}
    </>
  );
};

EditorContainer.displayName = 'EditorContainer';
