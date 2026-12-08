'use client';

import { clsx } from 'clsx';
import omit from 'lodash/omit.js';
import React, { useRef } from 'react';

import {
  type Element,
  isAuthoredPreview,
  type Range,
  type RootKey,
} from '../../facade';
import { failInvariant } from '../../internal/failInvariant';
import { mergePlateRenderedAttributes } from '../../internal/mergePlateRenderedAttributes';
import {
  getCompiledPlatePlugin,
  getPlateRuntime,
} from '../../internal/plugin/compilePlateModel';
import { isEditOnly } from '../../internal/plugin/isEditOnlyDisabled';
import type { Editor } from '../editor/Editor';
import {
  PlateCaretSlots,
  PlateEditorPlaceholderContext,
  PlateMountedViewContext,
  PlateReadOnlyContext,
  usePlateModel,
} from '../internal/plate-context';
import {
  type EditableHandlerResult,
  getHandlerView,
  type RuntimeEditableDOMBeforeInputContext,
  type RuntimeEditableHandlerContext,
  type RuntimeEditableInputEventContext,
  type RuntimeEditableProps,
  useOptionalEditorContext,
} from '../internal/plite-components';
import { useComposedRef } from '../internal/react-helpers';
import {
  createPlateRenderedAttributeStore,
  PlateRenderedAttributeContext,
} from '../internal/rendered-attributes';
import { useDeepCompareMemo } from '../internal/useDeepCompareMemo';
import { usePlateModelRevision } from '../internal/usePlateModelRevision';
import { EditorReadOnlyProvider } from '../plite-react';
import { createPluginContext } from '../plugin/createPluginContext.internal';
import { useEditor } from '../stores';
import { dispatchPlateShortcut } from '../utils/dispatchPlateShortcut.internal';
import {
  DOM_HANDLER_PROP_SET,
  DOM_HANDLERS,
  type DOMHandlerProp,
} from '../utils/dom-attributes.internal';
import {
  runClaimedEditableKeyDown,
  runEditableKeyDownFallback,
} from '../utils/editableKeyDown.internal';
import { pipeHandler } from '../utils/pipeHandler.internal';
import { pipeRenderElement } from '../utils/pipeRenderElement.internal';
import { pipeRenderLeaf } from '../utils/pipeRenderLeaf.internal';
import { pipeRenderText } from '../utils/pipeRenderText.internal';
import { TapOrderEffect } from '../utils/tapOrder.internal';
import { EditorRefEffect } from './EditorRefEffect';
import { PlateRoot } from './PlateRoot.internal';

type RebindContext<T> = Omit<T, 'editor'> & EditableHandlerContext;

/** Context passed to DOM event handlers on `EditorContent`. */
export type EditableHandlerContext = { editor: Editor };

/** Base input event context for `EditorContent`, extended by `EditableDOMBeforeInputContext`. */
export type EditableInputEventContext =
  RebindContext<RuntimeEditableInputEventContext>;

/** Context passed to `onDOMBeforeInput` handlers on `EditorContent`. */
export type EditableDOMBeforeInputContext =
  RebindContext<RuntimeEditableDOMBeforeInputContext>;

/** Handler for native `beforeinput` events on `EditorContent`. */
export type EditableDOMBeforeInputHandler = (
  event: InputEvent,
  context: EditableDOMBeforeInputContext
) => EditableHandlerResult;

/** Handler for keyboard `keydown` events on `EditorContent`. */
export type EditableKeyDownHandler = (
  event: React.KeyboardEvent<HTMLDivElement>,
  context: EditableHandlerContext
) => EditableHandlerResult;

/** Handler for mouse text selection completion on `EditorContent`. */
export type EditablePointerSelectionEndHandler = (
  selection: Range,
  context: EditableHandlerContext
) => void;

type RebindHandlers<T> = {
  [K in keyof T]: K extends `on${string}`
    ? NonNullable<T[K]> extends (...args: infer TArgs) => infer R
      ? TArgs extends [infer A, infer C extends RuntimeEditableHandlerContext]
        ? (first: A, context: RebindContext<C>) => R
        : T[K]
      : T[K]
    : T[K];
};

export type EditorContentProps<
  TElement extends Element = Element,
  TRoot extends RootKey = RootKey,
> = Omit<
  RebindHandlers<RuntimeEditableProps<TElement, TRoot>>,
  | 'domSpec'
  | 'renderElement'
  | 'renderLeaf'
  | 'renderPlaceholder'
  | 'renderText'
  | 'renderVoid'
  | 'scrollSelectionIntoView'
> & {
  /** Autofocus when it becomes editable (readOnly true -> false). */
  autoFocusOnEditable?: boolean;
  disabled?: boolean;
  ref?: React.Ref<HTMLDivElement>;
  scrollSelectionIntoView?: (
    editor: Editor,
    domRange: globalThis.Range
  ) => void;
};

type EditorContentEditable<TExtra extends object> = React.ComponentType<
  Omit<RuntimeEditableProps, 'root'> & TExtra
>;

const getPlateContentReadOnly = ({
  disabled,
  plateReadOnly,
  readOnly,
}: {
  disabled?: boolean;
  plateReadOnly?: boolean;
  readOnly?: boolean;
}) => (disabled ? true : (readOnly ?? plateReadOnly ?? false));

export function useEditorContentView<TExtra extends object>({
  autoFocusOnEditable,
  editable,
  editableExtra,
  readOnly: readOnlyProp,
  ref,
  ...props
}: EditorContentProps & {
  /**
   * The view's one editable. Pass a stable component, because a new host
   * element within a view generation remounts `PlateRoot`.
   */
  editable: EditorContentEditable<TExtra>;
  editableExtra: TExtra;
}) {
  const { editor } = usePlateModel();
  const plateReadOnly = React.use(PlateReadOnlyContext);
  const mountedView = React.use(PlateMountedViewContext);
  const enclosingView = useOptionalEditorContext();
  const editableRef = useRef<HTMLDivElement | null>(null);
  const generationRef = useRef(0);
  const previousElementRef = useRef<{
    element: HTMLDivElement;
    generation: number;
  } | null>(null);
  const [viewGeneration, setViewGeneration] = React.useState(0);
  React.useInsertionEffect(() => {
    generationRef.current = viewGeneration;
  }, [viewGeneration]);
  const bindEditable = React.useCallback((element: HTMLDivElement | null) => {
    editableRef.current = element;
    if (!element) return;
    const generation = generationRef.current;
    const previous = previousElementRef.current;
    previousElementRef.current = { element, generation };
    if (previous?.generation === generation && previous.element !== element) {
      setViewGeneration((current) => current + 1);
    }
  }, []);
  const combinedRef = useComposedRef(ref, bindEditable);

  const readOnly = getPlateContentReadOnly({
    disabled: props.disabled,
    plateReadOnly,
    readOnly: readOnlyProp,
  });

  if (!editor) {
    throw new Error(
      'Editor not found. Render EditorContent inside EditorRoot.'
    );
  }

  const followsRootLock =
    readOnlyProp === undefined &&
    (enclosingView === null || mountedView !== enclosingView);

  return (
    <EditorReadOnlyProvider readOnly={followsRootLock ? undefined : readOnly}>
      <PlateRoot
        key={viewGeneration}
        editableRef={editableRef}
        readOnly={readOnly}
        root={props.root}
      >
        <EditorContentBranch
          {...props}
          ref={combinedRef}
          editableRef={editableRef}
          autoFocusOnEditable={autoFocusOnEditable}
          plateReadOnly={readOnly}
          readOnly={readOnlyProp}
          editable={editable}
          editableExtra={editableExtra}
        />
      </PlateRoot>
    </EditorReadOnlyProvider>
  );
}

function EditorContentBranch<TExtra extends object>({
  autoFocusOnEditable,
  editable: Editable,
  editableExtra,
  editableRef,
  plateReadOnly,
  ref,
  ...props
}: EditorContentProps & {
  editable: EditorContentEditable<TExtra>;
  editableExtra: TExtra;
  editableRef: React.RefObject<HTMLDivElement | null>;
  plateReadOnly: boolean;
}) {
  const editor = useEditor();
  const { disabled, root, virtualized, ...editableInput } = {
    ...props,
    readOnly: plateReadOnly,
  };
  const modelRevision = usePlateModelRevision(editor);
  const { pluginCache, shortcutTable } = getPlateRuntime(editor);
  const domHandlerCache = pluginCache.on.dom;
  const pointerSelectionEndListeners = pluginCache.on.pointerSelectionEnd;
  const contentAttributes =
    pluginCache.contentAttributes[plateReadOnly ? 'readOnly' : 'editable'];
  const [renderedAttributeStore] = React.useState(
    createPlateRenderedAttributeStore
  );
  const renderElement = React.useMemo(() => {
    void modelRevision;

    return pipeRenderElement(editor, undefined, renderedAttributeStore);
  }, [editor, modelRevision, renderedAttributeStore]);
  const renderLeaf = React.useMemo(() => {
    void modelRevision;

    return pipeRenderLeaf(editor);
  }, [editor, modelRevision]);
  const renderText = React.useMemo(() => {
    void modelRevision;

    return pipeRenderText(editor);
  }, [editor, modelRevision]);
  const scrollSelectionIntoViewProp = editableInput.scrollSelectionIntoView;
  const scrollSelectionIntoView = React.useMemo<
    RuntimeEditableProps['scrollSelectionIntoView']
  >(() => {
    if (!scrollSelectionIntoViewProp) return undefined;

    return (_editor, domRange) => {
      scrollSelectionIntoViewProp(editor, domRange);
    };
  }, [editor, scrollSelectionIntoViewProp]);
  const pipedProps: RuntimeEditableProps = useDeepCompareMemo(() => {
    const nextProps: RuntimeEditableProps = {
      renderElement,
      renderLeaf,
      renderText,
      scrollSelectionIntoView,
    };

    const activeHandlerKeys = new Set<DOMHandlerProp>(
      Object.keys(domHandlerCache) as DOMHandlerProp[]
    );

    for (const [propKey, propValue] of Object.entries(editableInput)) {
      if (
        typeof propValue === 'function' &&
        DOM_HANDLER_PROP_SET.has(propKey)
      ) {
        activeHandlerKeys.add(propKey as DOMHandlerProp);
      }
    }

    const assignPipedHandler = <K extends DOMHandlerProp>(handlerKey: K) => {
      const handler = pipeHandler(editor, {
        editableProps: editableInput,
        handlerKey,
      });

      if (handler) {
        (nextProps as Record<DOMHandlerProp, unknown>)[handlerKey] = handler;
      }
    };

    activeHandlerKeys.forEach(assignPipedHandler);

    if (shortcutTable.length > 0) {
      const pipedHandler = nextProps.onKeyDown;

      nextProps.onKeyDown = (event, context) => {
        if (
          !dispatchPlateShortcut(
            getHandlerView(context),
            event.nativeEvent,
            shortcutTable
          )
        ) {
          return pipedHandler?.(event, context);
        }

        event.stopPropagation();

        return true;
      };
    }

    const propsListener = editableInput.onPointerSelectionEnd;

    if (pointerSelectionEndListeners.length > 0 || propsListener) {
      nextProps.onPointerSelectionEnd = (selection, context) => {
        const view = getHandlerView(context);
        const readOnly = view.read.view.isReadOnly() || isAuthoredPreview(view);
        const anchor = view.anchor(selection, {
          association: 'inward',
          deletion: 'nearest',
        });

        try {
          pointerSelectionEndListeners.forEach((name) => {
            const plugin =
              getCompiledPlatePlugin(editor, name) ??
              failInvariant('Expected value to be defined');
            const listener = plugin.on?.pointerSelectionEnd;
            const range = anchor.resolve();

            if (!listener || !range || isEditOnly(readOnly, plugin, 'on')) {
              return;
            }

            Reflect.apply(listener, undefined, [
              { ...createPluginContext(view, plugin), selection: range },
            ]);
          });

          const range = anchor.resolve();

          if (range) propsListener?.(range, context as EditableHandlerContext);
        } finally {
          anchor.release();
        }
      };
    }

    const pipedKeyDown = nextProps.onKeyDown;

    nextProps.onKeyDown = (event, context) => {
      const handled =
        runClaimedEditableKeyDown(event) || pipedKeyDown?.(event, context);

      if (
        handled ||
        event.isDefaultPrevented() ||
        event.nativeEvent.defaultPrevented
      ) {
        return handled;
      }

      return runEditableKeyDownFallback(event.currentTarget, event)
        ? undefined
        : handled;
    };

    return nextProps;
  }, [
    domHandlerCache,
    editableInput,
    editor,
    pointerSelectionEndListeners,
    renderElement,
    renderLeaf,
    renderText,
    scrollSelectionIntoView,
    shortcutTable,
  ]);
  const editableProps = useDeepCompareMemo(() => {
    const attributes = mergePlateRenderedAttributes(
      contentAttributes,
      omit(editableInput, [
        ...DOM_HANDLERS,
        'onPointerSelectionEnd',
        'scrollSelectionIntoView',
      ])
    );

    return {
      ...attributes,
      ...pipedProps,
      'aria-disabled': disabled,
      className: clsx('editor-editor', attributes.className),
      'data-readonly': plateReadOnly ? 'true' : undefined,
      readOnly: plateReadOnly,
    };
  }, [contentAttributes, disabled, editableInput, pipedProps, plateReadOnly]);

  const children = editor.read.children();

  // Don't render if editor is not ready (e.g., async value still loading)
  if (children.length === 0) {
    return null;
  }

  let afterEditable: React.ReactNode = null;
  let beforeEditable: React.ReactNode = null;

  getPlateRuntime(editor).pluginCache.slots.beforeEditable.forEach((name) => {
    const plugin =
      getCompiledPlatePlugin(editor, name) ??
      failInvariant('Expected value to be defined');
    if (isEditOnly(plateReadOnly, plugin, 'slots')) return;

    const BeforeEditable =
      plugin.slots.beforeEditable ??
      failInvariant('Expected value to be defined');

    beforeEditable = (
      <>
        {beforeEditable}
        <BeforeEditable editableRef={editableRef} />
      </>
    );
  });

  getPlateRuntime(editor).pluginCache.slots.afterEditable.forEach((name) => {
    const plugin =
      getCompiledPlatePlugin(editor, name) ??
      failInvariant('Expected value to be defined');
    if (isEditOnly(plateReadOnly, plugin, 'slots')) return;

    const AfterEditable =
      plugin.slots.afterEditable ??
      failInvariant('Expected value to be defined');

    afterEditable = (
      <>
        {afterEditable}
        <AfterEditable editableRef={editableRef} />
      </>
    );
  });

  const caretSlots = getPlateRuntime(editor).pluginCache.slots.caret.flatMap(
    (name) => {
      const plugin =
        getCompiledPlatePlugin(editor, name) ??
        failInvariant('Expected value to be defined');
      if (isEditOnly(plateReadOnly, plugin, 'slots')) return [];

      return [
        {
          Caret:
            plugin.slots.caret ?? failInvariant('Expected value to be defined'),
          name,
        },
      ];
    }
  );

  let content: React.ReactNode = (
    <PlateRenderedAttributeContext value={renderedAttributeStore}>
      <Editable
        {...editableExtra}
        {...editableProps}
        ref={ref}
        virtualized={virtualized}
      />

      <PlateEditorPlaceholderContext value={Boolean(editableProps.placeholder)}>
        <EditorRefEffect />
      </PlateEditorPlaceholderContext>
      <TapOrderEffect editableRef={editableRef} />
    </PlateRenderedAttributeContext>
  );

  getPlateRuntime(editor).pluginCache.slots.wrapContent.forEach((name) => {
    const plugin =
      getCompiledPlatePlugin(editor, name) ??
      failInvariant('Expected value to be defined');
    if (isEditOnly(plateReadOnly, plugin, 'slots')) return;

    const WrapContent =
      plugin.slots.wrapContent ?? failInvariant('Expected value to be defined');

    content = <WrapContent>{content}</WrapContent>;
  });

  return (
    <>
      <EditorContentStateEffect
        autoFocusOnEditable={autoFocusOnEditable}
        editor={editor}
        readOnly={plateReadOnly}
      />

      {beforeEditable}
      {content}
      {afterEditable}
      {caretSlots.length > 0 && <PlateCaretSlots slots={caretSlots} />}
    </>
  );
}

function EditorContentStateEffect({
  autoFocusOnEditable,
  editor,
  readOnly,
}: {
  editor: Editor;
  autoFocusOnEditable?: boolean;
  readOnly?: boolean;
}) {
  const prevReadOnly = React.useRef(readOnly);

  React.useEffect(() => {
    if (autoFocusOnEditable && prevReadOnly.current && !readOnly) {
      const point = editor.read.points.end([]);

      if (point) {
        editor.update.selection.set({ anchor: point, focus: point });
        editor.api.dom.focus();
      }
    }

    prevReadOnly.current = readOnly;
  }, [autoFocusOnEditable, editor, readOnly]);

  return null;
}
