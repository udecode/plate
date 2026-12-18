'use client';

import { clsx } from 'clsx';
import { dequal } from 'dequal';
import React, { useRef } from 'react';

import {
  type DecorationAttributes,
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
import {
  isInkDrawOverlayActive,
  subscribeInkDrawOverlayActive,
} from '../../internal/plugin/domFreeze.internal';
import { isEditOnly } from '../../internal/plugin/isEditOnlyDisabled';
import { withPluginContext } from '../../lib/plugin/createPluginContext.internal';
import { PLUGINS } from '../../utils/plate-keys';
import type { Editor } from '../editor/Editor';
import {
  PlateCaretSlots,
  PlateDOMEditabilityFreezeContext,
  PlateEditorPlaceholderContext,
  PlateModelRevisionContext,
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
import {
  useComposedRef,
  useIsomorphicLayoutEffect,
} from '../internal/react-helpers';
import {
  createPlateRenderedAttributeStore,
  PlateRenderedAttributeContext,
} from '../internal/rendered-attributes';
import {
  captureTrailingBlockPointerDown,
  isEligibleTrailingBlockClick,
  type TrailingBlockPointerDown,
  tryFocusOrAppendTrailingBlockBelow,
} from '../internal/trailingBlockClick.internal';
import { EditorReadOnlyProvider } from '../plite-react';
import { useEditor } from '../stores';
import { useEditorOverlayOpen } from '../stores/plate/useEditorOverlay';
import { dispatchPlateShortcut } from '../utils/dispatchPlateShortcut.internal';
import {
  DOM_HANDLER_PROP_SET,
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

const FIRST_BLOCK_PATH = [0] as const;

const shallowEqualPlainRecord = (
  left: Record<string, unknown>,
  right: Record<string, unknown>
): boolean => {
  if (left === right) return true;
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);

  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (!Object.hasOwn(right, key) || !Object.is(left[key], right[key])) {
      return false;
    }
  }

  return true;
};

const shallowEqualAttributes = (
  left: Record<string, unknown>,
  right: Record<string, unknown>
): boolean => {
  if (left === right) return true;
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);

  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (!Object.hasOwn(right, key)) return false;
    const lv = left[key];
    const rv = right[key];

    if (Object.is(lv, rv)) continue;
    if (
      key === 'style' &&
      lv !== null &&
      rv !== null &&
      typeof lv === 'object' &&
      typeof rv === 'object' &&
      shallowEqualPlainRecord(
        lv as Record<string, unknown>,
        rv as Record<string, unknown>
      )
    ) {
      continue;
    }
    if (
      key === 'placeholder' &&
      lv !== null &&
      rv !== null &&
      typeof lv === 'object' &&
      typeof rv === 'object' &&
      dequal(lv, rv)
    ) {
      continue;
    }

    return false;
  }

  return true;
};

const useStableRecord = <T extends Record<string, unknown>>(
  value: T,
  equals: (
    left: Record<string, unknown>,
    right: Record<string, unknown>
  ) => boolean
): T => {
  const [stable, setStable] = React.useState<T>(value);

  if (!equals(stable, value)) {
    setStable(value);

    return value;
  }

  return stable;
};

const GET_FALSE = () => false;

function PlateEditable<TExtra extends object>({
  editable: Editable,
  editableExtra,
  editableProps,
  editableRef,
  ref,
  virtualized,
}: {
  editable: EditorContentEditable<TExtra>;
  editableExtra: TExtra;
  editableProps: Omit<RuntimeEditableProps, 'root'>;
  editableRef: React.RefObject<HTMLDivElement | null>;
  ref?: React.Ref<HTMLDivElement>;
  virtualized?: EditorContentProps['virtualized'];
}) {
  const editor = useEditor();
  const domFrozen = React.use(PlateDOMEditabilityFreezeContext);
  const subscribeInkDraw = React.useCallback(
    (listener: () => void) => subscribeInkDrawOverlayActive(editor, listener),
    [editor]
  );
  const getInkDrawSnapshot = React.useCallback(
    () => isInkDrawOverlayActive(editor),
    [editor]
  );
  const inkDrawActive = React.useSyncExternalStore(
    subscribeInkDraw,
    getInkDrawSnapshot,
    GET_FALSE
  );
  const freezeActive = domFrozen || inkDrawActive;
  const prevFreezeActiveRef = useRef(freezeActive);

  useIsomorphicLayoutEffect(() => {
    if (prevFreezeActiveRef.current === freezeActive) return;
    prevFreezeActiveRef.current = freezeActive;

    const editable = editableRef.current;

    if (!editable) return;

    const EventCtor = editable.ownerDocument?.defaultView?.Event ?? Event;

    editable.dispatchEvent(new EventCtor('editor-dom-freeze-change'));
  }, [editableRef, freezeActive]);

  return (
    <Editable
      {...editableExtra}
      {...editableProps}
      contentEditable={domFrozen ? false : editableProps.contentEditable}
      data-editor-draw-active={freezeActive ? 'true' : undefined}
      data-ink-frozen={domFrozen ? 'true' : undefined}
      ref={ref}
      virtualized={virtualized}
    />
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
  const {
    disabled,
    renderUnknownElement,
    root,
    scrollSelectionIntoView: scrollSelectionIntoViewProp,
    virtualized,
    ...restProps
  } = props;
  const rawHandlerProps: Record<string, unknown> = {};
  const rawAttributeProps: Record<string, unknown> = {
    readOnly: plateReadOnly,
  };

  for (const key of Object.keys(restProps)) {
    const value = (restProps as Record<string, unknown>)[key];

    if (DOM_HANDLER_PROP_SET.has(key) || key === 'onPointerSelectionEnd') {
      rawHandlerProps[key] = value;
    } else if (key !== 'readOnly') {
      rawAttributeProps[key] = value;
    }
  }

  const handlerInput = useStableRecord(
    rawHandlerProps,
    shallowEqualPlainRecord
  );
  const attributeInput = useStableRecord(
    rawAttributeProps,
    shallowEqualAttributes
  );
  const modelRevision = React.use(PlateModelRevisionContext);
  const { pluginCache, shortcutTable } = getPlateRuntime(editor);
  const hasTrailingBlockPlugin = Boolean(
    getCompiledPlatePlugin(editor, PLUGINS.trailingBlock)
  );
  const trailingClickPointerDownRef = useRef<TrailingBlockPointerDown | null>(
    null
  );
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
  const scrollSelectionIntoView = React.useMemo<
    RuntimeEditableProps['scrollSelectionIntoView']
  >(() => {
    if (!scrollSelectionIntoViewProp) return undefined;

    return (_editor, domRange) => {
      scrollSelectionIntoViewProp(editor, domRange);
    };
  }, [editor, scrollSelectionIntoViewProp]);
  const pipedProps: RuntimeEditableProps = React.useMemo(() => {
    const nextProps: RuntimeEditableProps = {
      renderElement,
      renderLeaf,
      renderText,
      ...(renderUnknownElement ? { renderUnknownElement } : {}),
      scrollSelectionIntoView,
    };

    const activeHandlerKeys = new Set<DOMHandlerProp>(
      Object.keys(domHandlerCache) as DOMHandlerProp[]
    );

    for (const propKey of Object.keys(handlerInput)) {
      if (
        typeof handlerInput[propKey] === 'function' &&
        DOM_HANDLER_PROP_SET.has(propKey)
      ) {
        activeHandlerKeys.add(propKey as DOMHandlerProp);
      }
    }

    const assignPipedHandler = <K extends DOMHandlerProp>(handlerKey: K) => {
      const handler = pipeHandler(editor, {
        editableProps: handlerInput as Partial<Record<DOMHandlerProp, unknown>>,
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

    const propsListener = handlerInput.onPointerSelectionEnd as
      | EditorContentProps['onPointerSelectionEnd']
      | undefined;

    if (pointerSelectionEndListeners.length > 0 || propsListener) {
      nextProps.onPointerSelectionEnd = (selection, context) => {
        const view = getHandlerView(context);
        const readOnly =
          view.read.view.isBlocksReadOnly() || isAuthoredPreview(view);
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
              withPluginContext(view, plugin, { selection: range }),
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
      if (disabled) return undefined;

      const handled =
        runClaimedEditableKeyDown(event) || pipedKeyDown?.(event, context);

      if (
        handled ||
        event.isDefaultPrevented() ||
        event.nativeEvent.defaultPrevented
      ) {
        return handled;
      }

      const view = getHandlerView(context);

      if (view.read.view.isBlocksReadOnly()) {
        return handled;
      }

      return runEditableKeyDownFallback(event.currentTarget, event)
        ? undefined
        : handled;
    };

    if (hasTrailingBlockPlugin) {
      const pipedPointerDownCapture = nextProps.onPointerDownCapture;
      const pipedPointerDown = nextProps.onPointerDown;
      const pipedClick = nextProps.onClick;

      nextProps.onPointerDownCapture = (event, context) => {
        trailingClickPointerDownRef.current = captureTrailingBlockPointerDown(
          {
            button: event.button,
            clientX: event.clientX,
            clientY: event.clientY,
            defaultPrevented:
              event.isDefaultPrevented() || event.nativeEvent.defaultPrevented,
            target: event.target,
          },
          event.currentTarget
        );

        return pipedPointerDownCapture?.(event, context);
      };

      nextProps.onPointerDown = (event, context) => {
        const result = pipedPointerDown?.(event, context);

        if (event.isDefaultPrevented() || event.nativeEvent.defaultPrevented) {
          trailingClickPointerDownRef.current = { eligible: false };
        }

        return result;
      };

      nextProps.onClick = (event, context) => {
        const down = trailingClickPointerDownRef.current;
        trailingClickPointerDownRef.current = null;
        pipedClick?.(event, context);

        if (
          !isEligibleTrailingBlockClick(
            down,
            {
              altKey: event.altKey,
              button: event.button,
              clientX: event.clientX,
              clientY: event.clientY,
              ctrlKey: event.ctrlKey,
              defaultPrevented:
                event.isDefaultPrevented() ||
                event.nativeEvent.defaultPrevented,
              metaKey: event.metaKey,
              shiftKey: event.shiftKey,
              target: event.target,
            },
            event.currentTarget,
            { rejectExpandedSelection: true }
          )
        ) {
          return;
        }

        const view = getHandlerView(context);

        if (tryFocusOrAppendTrailingBlockBelow(view, event.clientY)) {
          // native-override: prevent fallback nearest-text caret placement after focusing or appending a trailing block
          event.preventDefault();
        }
      };
    }

    return nextProps;
  }, [
    disabled,
    domHandlerCache,
    editor,
    handlerInput,
    hasTrailingBlockPlugin,
    pointerSelectionEndListeners,
    renderElement,
    renderLeaf,
    renderText,
    renderUnknownElement,
    scrollSelectionIntoView,
    shortcutTable,
  ]);
  const editableProps = React.useMemo(() => {
    const attributes = mergePlateRenderedAttributes(
      contentAttributes,
      attributeInput as DecorationAttributes
    );

    return {
      ...attributes,
      ...pipedProps,
      'aria-disabled': disabled,
      className: clsx('editor-editor', attributes.className),
      'data-readonly': plateReadOnly ? 'true' : undefined,
      readOnly: plateReadOnly,
    };
  }, [attributeInput, contentAttributes, disabled, pipedProps, plateReadOnly]);

  // Don't render if editor is not ready (e.g., async value still loading)
  if (!editor.read.nodes.get(FIRST_BLOCK_PATH)) {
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

  const hasViewElementAttributes =
    pluginCache.useViewElementAttributes.length > 0;
  let content: React.ReactNode = (
    <PlateRenderedAttributeContext value={renderedAttributeStore}>
      <PlateEditable
        editable={Editable}
        editableExtra={editableExtra}
        editableProps={editableProps}
        editableRef={editableRef}
        ref={ref}
        virtualized={virtualized}
      />

      {hasViewElementAttributes ? (
        <PlateEditorPlaceholderContext
          value={Boolean(editableProps.placeholder)}
        >
          <EditorRefEffect />
        </PlateEditorPlaceholderContext>
      ) : null}
      <EditorOverlayAttributeEffect editableRef={editableRef} />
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
      {autoFocusOnEditable ? (
        <EditorContentStateEffect
          autoFocusOnEditable={autoFocusOnEditable}
          editor={editor}
          readOnly={plateReadOnly}
        />
      ) : null}

      {beforeEditable}
      {content}
      {afterEditable}
      {caretSlots.length > 0 && <PlateCaretSlots slots={caretSlots} />}
    </>
  );
}

function EditorOverlayAttributeEffect({
  editableRef,
}: {
  editableRef: React.RefObject<HTMLDivElement | null>;
}) {
  const overlayOpen = useEditorOverlayOpen();

  useIsomorphicLayoutEffect(() => {
    const editable = editableRef.current;

    if (!editable) return undefined;

    if (overlayOpen) {
      editable.setAttribute('data-editor-overlay-open', 'true');
    } else {
      editable.removeAttribute('data-editor-overlay-open');
    }

    return () => {
      editable.removeAttribute('data-editor-overlay-open');
    };
  }, [editableRef, overlayOpen]);

  return null;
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
