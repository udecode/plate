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
import {
  getBuiltInShellAttacher,
  PLATE_SHELL_CAPABILITY,
} from '../../internal/plugin/plateRuntime';
import { PLUGINS } from '../../utils/plate-keys';
import type { Editor } from '../editor/Editor';
import {
  PlateCaretSlots,
  PlateDOMEditabilityFreezeContext,
  usePlateModel,
  usePlateModelReadOnly,
  usePlateScope,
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
  isPointDrag,
  tryFocusOrAppendTrailingBlockBelow,
} from '../internal/trailingBlockClick.internal';
import { usePlateModelRevision } from '../internal/usePlateModelRevision';
import { EditorReadOnlyProvider } from '../plite-react';
import { createPluginContext } from '../plugin/createPluginContext.internal';
import { useEditor } from '../stores';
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
import { attachTapOrderRecorder } from '../utils/tapOrder.internal';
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
  const plateReadOnly = usePlateModelReadOnly(usePlateModel());
  const mountedView = usePlateScope().mountedView ?? null;
  const enclosingView = useOptionalEditorContext();
  const editableRef = useRef<HTMLDivElement | null>(null);
  const generationRef = useRef(0);
  const retiringRef = useRef(false);
  const previousElementRef = useRef<{
    element: HTMLDivElement;
    generation: number;
  } | null>(null);
  const tapOrderCleanupRef = useRef<(() => void) | undefined>(undefined);
  const tapOrderWindowRef = useRef<Window | null>(null);
  const [viewGeneration, setViewGeneration] = React.useState(0);
  React.useInsertionEffect(() => {
    generationRef.current = viewGeneration;
  }, [viewGeneration]);
  const bindEditable = React.useCallback((element: HTMLDivElement | null) => {
    editableRef.current = element;
    const nextView = element?.ownerDocument.defaultView ?? null;
    if (nextView !== tapOrderWindowRef.current) {
      tapOrderCleanupRef.current?.();
      tapOrderCleanupRef.current = element
        ? attachTapOrderRecorder(element)
        : undefined;
      tapOrderWindowRef.current = tapOrderCleanupRef.current ? nextView : null;
    }
    if (!element) return;
    const generation = generationRef.current;
    const previous = previousElementRef.current;
    previousElementRef.current = { element, generation };
    if (previous?.generation === generation && previous.element !== element) {
      retiringRef.current = true;
      setViewGeneration((current) => current + 1);
    }
  }, []);
  const combinedRef = useComposedRef(ref, bindEditable);

  const readOnly = getPlateContentReadOnly({
    disabled: props.disabled,
    plateReadOnly,
    readOnly: readOnlyProp,
  });

  const followsRootLock =
    readOnlyProp === undefined &&
    (enclosingView === null || mountedView !== enclosingView);

  return (
    <EditorReadOnlyProvider readOnly={followsRootLock ? undefined : readOnly}>
      <PlateRoot
        key={viewGeneration}
        editableRef={editableRef}
        followsRootLock={
          followsRootLock && !props.disabled && viewGeneration === 0
        }
        readOnly={readOnly}
        retiringRef={retiringRef}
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
const BUILT_IN_SHELL_BITS = [
  PLATE_SHELL_CAPABILITY.NAVIGATION_FEEDBACK,
  PLATE_SHELL_CAPABILITY.BLOCK_PLACEHOLDER,
  PLATE_SHELL_CAPABILITY.LIST,
] as const;

const readCompiledSlots = <
  K extends 'afterEditable' | 'beforeEditable' | 'caret' | 'wrapContent',
>(
  editor: Editor,
  plateReadOnly: boolean,
  slot: K
) =>
  getPlateRuntime(editor).pluginCache.slots[slot].flatMap((name) => {
    const plugin = getCompiledPlatePlugin(editor, name);
    const component = plugin?.slots[slot];

    return plugin && component && !isEditOnly(plateReadOnly, plugin, 'slots')
      ? [{ component, name }]
      : [];
  });

function InkDrawFreezeBridge({
  editor,
  onChange,
}: {
  editor: Editor;
  onChange: (active: boolean) => void;
}) {
  const active = React.useSyncExternalStore(
    React.useCallback(
      (listener: () => void) => subscribeInkDrawOverlayActive(editor, listener),
      [editor]
    ),
    () => isInkDrawOverlayActive(editor),
    GET_FALSE
  );

  useIsomorphicLayoutEffect(() => {
    onChange(active);
  }, [active, onChange]);

  return null;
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
  const modelRevision = usePlateModelRevision(editor);
  const { pluginCache, shortcutTable } = getPlateRuntime(editor);
  const { shellCapabilityMask } = pluginCache;
  const hasInk = (shellCapabilityMask & PLATE_SHELL_CAPABILITY.INK) !== 0;
  const builtInShellMask =
    shellCapabilityMask &
    (PLATE_SHELL_CAPABILITY.NAVIGATION_FEEDBACK |
      PLATE_SHELL_CAPABILITY.BLOCK_PLACEHOLDER |
      PLATE_SHELL_CAPABILITY.LIST);
  const hasCustomViewElementAttributes =
    (shellCapabilityMask & PLATE_SHELL_CAPABILITY.CUSTOM_VIEW_ATTRIBUTES) !== 0;
  const hasTrailingBlockPlugin = Boolean(
    getCompiledPlatePlugin(editor, PLUGINS.trailingBlock)
  );
  const trailingClickPointerDownRef = useRef<{ x: number; y: number } | null>(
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

    if (hasTrailingBlockPlugin) {
      const pipedPointerDown = nextProps.onPointerDown;
      const pipedClick = nextProps.onClick;

      nextProps.onPointerDown = (event, context) => {
        trailingClickPointerDownRef.current =
          event.target === event.currentTarget && event.button === 0
            ? { x: event.clientX, y: event.clientY }
            : null;

        return pipedPointerDown?.(event, context);
      };

      nextProps.onClick = (event, context) => {
        const down = trailingClickPointerDownRef.current;
        trailingClickPointerDownRef.current = null;
        pipedClick?.(event, context);

        if (
          event.isDefaultPrevented() ||
          event.nativeEvent.defaultPrevented ||
          event.button !== 0 ||
          event.shiftKey ||
          event.metaKey ||
          event.ctrlKey ||
          event.altKey ||
          event.target !== event.currentTarget ||
          isPointDrag(down, { x: event.clientX, y: event.clientY })
        ) {
          return;
        }

        const domSelection =
          event.currentTarget.ownerDocument.defaultView?.getSelection();

        if (
          domSelection &&
          !domSelection.isCollapsed &&
          domSelection.anchorNode &&
          event.currentTarget.contains(domSelection.anchorNode)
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

  const hasEditorPlaceholder = Boolean(editableProps.placeholder);
  const hasEditorPlaceholderRef = useRef(hasEditorPlaceholder);
  const blockPlaceholderSyncRef = useRef<(() => void) | null>(null);
  const [listFlush, setListFlush] = React.useState<{
    flush: () => void;
    tick: number;
  } | null>(null);

  useIsomorphicLayoutEffect(() => {
    hasEditorPlaceholderRef.current = hasEditorPlaceholder;
    blockPlaceholderSyncRef.current?.();
  }, [hasEditorPlaceholder]);

  useIsomorphicLayoutEffect(() => {
    if (builtInShellMask === 0) return undefined;

    const cleanups: Array<() => void> = [];
    const attachContext = {
      editor,
      getHasEditorPlaceholder: () => hasEditorPlaceholderRef.current,
      requestPostCommitFlush: (flush: () => void) =>
        setListFlush((prev) => ({ flush, tick: (prev?.tick ?? 0) + 1 })),
      setBlockPlaceholderSync: (sync: (() => void) | null) => {
        blockPlaceholderSyncRef.current = sync;
      },
      store: renderedAttributeStore,
    };

    for (const bit of BUILT_IN_SHELL_BITS) {
      if ((builtInShellMask & bit) === 0) continue;
      const stop = getBuiltInShellAttacher(bit)?.(attachContext);

      if (stop) cleanups.push(stop);
    }

    return () => {
      for (let i = cleanups.length - 1; i >= 0; i -= 1) cleanups[i]?.();
    };
  }, [builtInShellMask, editor, renderedAttributeStore]);

  const domFrozen = React.use(PlateDOMEditabilityFreezeContext);
  const [inkDrawActive, setInkDrawActive] = React.useState(false);
  const freezeActive = domFrozen || (hasInk && inkDrawActive);
  const prevFreezeActiveRef = useRef(freezeActive);

  useIsomorphicLayoutEffect(() => {
    if (prevFreezeActiveRef.current === freezeActive) return;
    prevFreezeActiveRef.current = freezeActive;
    const editable = editableRef.current;

    if (!editable) return;
    const EventCtor = editable.ownerDocument?.defaultView?.Event ?? Event;

    editable.dispatchEvent(new EventCtor('editor-dom-freeze-change'));
  }, [editableRef, freezeActive]);

  // Don't render if editor is not ready (e.g., async value still loading)
  if (!editor.read.nodes.get(FIRST_BLOCK_PATH)) {
    return null;
  }

  let beforeEditable: React.ReactNode = null;
  for (const { component: BeforeEditable } of readCompiledSlots(
    editor,
    plateReadOnly,
    'beforeEditable'
  )) {
    beforeEditable = (
      <>
        {beforeEditable}
        <BeforeEditable editableRef={editableRef} />
      </>
    );
  }

  let afterEditable: React.ReactNode = null;
  for (const { component: AfterEditable } of readCompiledSlots(
    editor,
    plateReadOnly,
    'afterEditable'
  )) {
    afterEditable = (
      <>
        {afterEditable}
        <AfterEditable editableRef={editableRef} />
      </>
    );
  }

  const caretSlots = readCompiledSlots(editor, plateReadOnly, 'caret').map(
    ({ component: Caret, name }) => ({
      Caret,
      name,
    })
  );

  let content: React.ReactNode = (
    <PlateRenderedAttributeContext value={renderedAttributeStore}>
      {hasInk ? (
        <InkDrawFreezeBridge editor={editor} onChange={setInkDrawActive} />
      ) : null}
      <Editable
        {...editableExtra}
        {...editableProps}
        contentEditable={domFrozen ? false : editableProps.contentEditable}
        data-editor-draw-active={freezeActive ? 'true' : undefined}
        data-ink-frozen={domFrozen ? 'true' : undefined}
        ref={ref}
        virtualized={virtualized}
      />

      {hasCustomViewElementAttributes ? <EditorRefEffect /> : null}
    </PlateRenderedAttributeContext>
  );

  for (const { component: WrapContent } of readCompiledSlots(
    editor,
    plateReadOnly,
    'wrapContent'
  )) {
    content = <WrapContent>{content}</WrapContent>;
  }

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
      {listFlush ? (
        <ListNumberFlush flush={listFlush.flush} tick={listFlush.tick} />
      ) : null}
      {caretSlots.length > 0 && <PlateCaretSlots slots={caretSlots} />}
    </>
  );
}

function ListNumberFlush({ flush, tick }: { flush: () => void; tick: number }) {
  useIsomorphicLayoutEffect(() => {
    void tick;
    flush();
  }, [flush, tick]);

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
