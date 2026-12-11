import React, { type HTMLAttributes } from 'react';

import { failInvariant } from '../../internal/failInvariant';
import {
  getCompiledPlatePlugin,
  getPlateRuntime,
} from '../../internal/plugin/compilePlateModel';
import { isEditOnly } from '../../internal/plugin/isEditOnlyDisabled';
import { getPlateRuntimeOwner } from '../../internal/plugin/plateRuntime';
import {
  NO_PLATE_MODEL_REVISION,
  PlateScopeContext,
  type PlateTarget,
  useAreaScope,
  usePlateRootModelRevision,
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

const EditorContainerBody = ({
  containerRef,
  editor,
  mainContainer,
}: {
  containerRef: PlateTarget['containerRef'];
  editor: PlateTarget['editor'];
  mainContainer: React.ReactNode;
}) => {
  const {
    afterContainer: afterContainerNames,
    beforeContainer: beforeContainerNames,
  } = getPlateRuntime(editor).pluginCache.slots;

  if (beforeContainerNames.length === 0 && afterContainerNames.length === 0) {
    return mainContainer;
  }

  return (
    <>
      {beforeContainerNames.length > 0 ? (
        <EditorContainerSlots
          containerRef={containerRef}
          editor={editor}
          slotNames={beforeContainerNames}
          slotType="beforeContainer"
        />
      ) : null}
      {mainContainer}
      {afterContainerNames.length > 0 ? (
        <EditorContainerSlots
          containerRef={containerRef}
          editor={editor}
          slotNames={afterContainerNames}
          slotType="afterContainer"
        />
      ) : null}
    </>
  );
};

const StandaloneEditorContainerBody = ({
  containerRef,
  editor,
  mainContainer,
}: {
  containerRef: PlateTarget['containerRef'];
  editor: PlateTarget['editor'];
  mainContainer: React.ReactNode;
}) => {
  usePlateModelRevision(editor);

  return (
    <EditorContainerBody
      containerRef={containerRef}
      editor={editor}
      mainContainer={mainContainer}
    />
  );
};

const EditorContainerSlots = ({
  containerRef,
  editor,
  slotNames,
  slotType,
}: {
  containerRef: PlateTarget['containerRef'];
  editor: PlateTarget['editor'];
  slotNames: readonly string[];
  slotType: 'afterContainer' | 'beforeContainer';
}) => {
  const readOnly = useEditorSelector(
    editor,
    (current) => current.read.view.isReadOnly(),
    { dependsOn: 'readOnly' }
  );

  let rendered: React.ReactNode = null;

  slotNames.forEach((name) => {
    const plugin =
      getCompiledPlatePlugin(editor, name) ??
      failInvariant('Expected value to be defined');
    if (isEditOnly(readOnly, plugin, 'slots')) return;

    const Slot =
      plugin.slots[slotType] ?? failInvariant('Expected value to be defined');

    rendered = (
      <>
        {rendered}
        <Slot containerRef={containerRef} />
      </>
    );
  });

  return rendered;
};

export const EditorContainer = ({
  children,
  ...props
}: HTMLAttributes<HTMLDivElement>) => {
  const around = usePlateScope();
  const area = useAreaScope(around);
  const { containerRef, editor } =
    useScopeTarget(area) ??
    failInvariant('EditorContainer requires an active Plate editor.');
  const { rootStore } = around;
  const model = rootStore?.model ?? null;
  const editorRef = React.useRef(editor);

  React.useInsertionEffect(() => {
    editorRef.current = editor;
  }, [editor]);

  const contextRevision = usePlateRootModelRevision(rootStore);
  const needsOwnModelRevision =
    !model ||
    getPlateRuntimeOwner(model.editor) !== getPlateRuntimeOwner(editor) ||
    contextRevision === NO_PLATE_MODEL_REVISION;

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

  const mainContainer = (
    <div ref={ref} {...props}>
      <PlateScopeContext value={area}>{children}</PlateScopeContext>
    </div>
  );

  if (needsOwnModelRevision) {
    return (
      <StandaloneEditorContainerBody
        containerRef={containerRef}
        editor={editor}
        mainContainer={mainContainer}
      />
    );
  }

  const {
    afterContainer: afterContainerNames,
    beforeContainer: beforeContainerNames,
  } = getPlateRuntime(editor).pluginCache.slots;

  if (beforeContainerNames.length === 0 && afterContainerNames.length === 0) {
    return mainContainer;
  }

  return (
    <>
      {beforeContainerNames.length > 0 ? (
        <EditorContainerSlots
          containerRef={containerRef}
          editor={editor}
          slotNames={beforeContainerNames}
          slotType="beforeContainer"
        />
      ) : null}
      {mainContainer}
      {afterContainerNames.length > 0 ? (
        <EditorContainerSlots
          containerRef={containerRef}
          editor={editor}
          slotNames={afterContainerNames}
          slotType="afterContainer"
        />
      ) : null}
    </>
  );
};

EditorContainer.displayName = 'EditorContainer';
