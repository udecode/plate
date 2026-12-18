import React, { type HTMLAttributes } from 'react';

import { failInvariant } from '../../internal/failInvariant';
import {
  getCompiledPlatePlugin,
  getPlateRuntime,
} from '../../internal/plugin/compilePlateModel';
import { isEditOnly } from '../../internal/plugin/isEditOnlyDisabled';
import { getPlateRuntimeOwner } from '../../internal/plugin/plateRuntime';
import { PLUGINS } from '../../utils/plate-keys';
import {
  NO_PLATE_MODEL_REVISION,
  PlateModelContext,
  PlateModelRevisionContext,
  PlateScopeContext,
  type PlateTarget,
  useAreaScope,
  usePlateScope,
  useScopeTarget,
} from '../internal/plate-context';
import { useIsomorphicLayoutEffect } from '../internal/react-helpers';
import {
  captureTrailingBlockPointerDown,
  isEligibleTrailingBlockClick,
  isScrollbarClick,
  type TrailingBlockPointerDown,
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

const attachTrailingBlockClick = (
  node: HTMLDivElement,
  editorRef: React.RefObject<PlateTarget['editor']>
) => {
  let pointerDown: TrailingBlockPointerDown | null = null;
  const onPointerDownCapture = (event: PointerEvent) => {
    pointerDown = captureTrailingBlockPointerDown(event, node);
  };
  const onPointerDown = (event: PointerEvent) => {
    if (event.defaultPrevented) {
      pointerDown = { eligible: false };
    }
  };
  const onClick = (event: MouseEvent) => {
    const down = pointerDown;
    pointerDown = null;

    if (
      !isEligibleTrailingBlockClick(down, event, node) ||
      isScrollbarClick(node, event.clientX, event.clientY)
    ) {
      return;
    }

    tryFocusOrAppendTrailingBlockBelow(editorRef.current, event.clientY);
  };

  node.addEventListener('pointerdown', onPointerDownCapture, true);
  node.addEventListener('pointerdown', onPointerDown);
  node.addEventListener('click', onClick);

  return () => {
    node.removeEventListener('pointerdown', onPointerDownCapture, true);
    node.removeEventListener('pointerdown', onPointerDown);
    node.removeEventListener('click', onClick);
  };
};

export const EditorContainer = ({
  children,
  ...props
}: HTMLAttributes<HTMLDivElement>) => {
  const area = useAreaScope(usePlateScope());
  const { containerRef, editor } =
    useScopeTarget(area) ??
    failInvariant('EditorContainer requires an active Plate editor.');
  const model = React.use(PlateModelContext);
  const editorRef = React.useRef(editor);

  React.useInsertionEffect(() => {
    editorRef.current = editor;
  }, [editor]);

  const contextRevision = React.use(PlateModelRevisionContext);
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
  const hasTrailingBlockPlugin = Boolean(
    getCompiledPlatePlugin(editor, PLUGINS.trailingBlock)
  );
  const hasTrailingBlockRef = React.useRef(hasTrailingBlockPlugin);

  React.useInsertionEffect(() => {
    scrollRefRef.current = scrollElementRef;
    hasTrailingBlockRef.current = hasTrailingBlockPlugin;
  }, [hasTrailingBlockPlugin, scrollElementRef]);

  const ref = React.useCallback(
    (node: HTMLDivElement | null) => {
      detachClickRef.current?.();
      detachClickRef.current = null;
      containerRef.current = node;
      if (node) {
        attachedScrollRef.current = scrollRefRef.current;
        scrollRefRef.current(node);
        if (hasTrailingBlockRef.current) {
          detachClickRef.current = attachTrailingBlockClick(node, editorRef);
        }
      } else {
        attachedScrollRef.current?.(null);
        attachedScrollRef.current = null;
      }
    },
    [containerRef]
  );

  useIsomorphicLayoutEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    if (attachedScrollRef.current !== scrollElementRef) {
      attachedScrollRef.current?.(null);
      attachedScrollRef.current = scrollElementRef;
      scrollElementRef(node);
    }
    if (hasTrailingBlockPlugin && !detachClickRef.current) {
      detachClickRef.current = attachTrailingBlockClick(node, editorRef);
    } else if (!hasTrailingBlockPlugin && detachClickRef.current) {
      detachClickRef.current();
      detachClickRef.current = null;
    }
  }, [containerRef, hasTrailingBlockPlugin, scrollElementRef]);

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
