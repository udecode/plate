import React, {
  createElement,
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useInsertionEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { renderInitialEditableHtml } from '#react-markup-source';

import {
  DOMHostPort,
  type Editor,
  isEditorFocused,
  isEditorViewing,
  type NodeKey,
  subscribeEditorViewState,
} from '../core';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import { getFacetByName } from '../core/plugin-core';
import { isFunction } from '../core/plugin-utils';
import { setEditorViewComposing } from '../core/view-composition';
import type { MountedEditorHandle } from '../dom';
import { withEditorClass } from '../dom/dom-tree';
import { extendDomHostPort } from '../dom/host-queries';
import { extendedInputHost } from '../dom/input/extended-host';
import { mountEditor } from '../dom/mount';
import { EditorContext, useEditor, usePlateEditableRef } from './context';
import {
  assignRef,
  EditorInspectorContext,
  EditorReadOnlyContext,
  FULL_VIEW_HOOK,
  isTargetInEl,
  type PlateViewProps,
  recoverFocusedSpacer,
  resolveNodeSelectionFocusElement,
  VIEW_HOST_FACET,
  ViewEditableContext,
} from './plate-view-shared';
import { wrapProviders } from './widget-portals';

export {
  EditorInspectorContext,
  ElementContext,
  type ElementContextValue,
  type PlateViewProps,
  ViewEditableContext,
} from './plate-view-shared';

const DIV_FWD_RE =
  /^(aria-|data-|autoC|(id|title|role|dir|lang|hidden|spellCheck|inputMode|enterKeyHint|translate|draggable|accessKey|on(Blur|Click|Drag(Leave|Over)|Drop|Focus|(Key|Mouse|Pointer)(Down|Up))(Capture)?)$)/;
const NATIVE_EVS = 'Copy Cut Paste Input DragStart DragEnd'.split(' ');
const DEFAULT_STYLE: React.CSSProperties = {
  outline: 'none',
  overflowWrap: 'break-word',
  position: 'relative',
  whiteSpace: 'pre-wrap',
  zIndex: 0,
};

const NOOP_SUB = () => () => {};
const RET_TRUE = () => true;
const RET_FALSE = () => false;

const computeEffectiveRo = (
  editor: Editor,
  port: unknown,
  p: { readonly disabled?: boolean; readonly readOnly?: boolean }
) => {
  if (p.readOnly || p.disabled) return true;
  const ie = EDITOR_INTERNALS.get(editor);
  return ie?.getActiveProjectionMode?.()
    ? false
    : Boolean(
        (ie?.isReadOnly?.(port ?? undefined) ?? editor.state.readOnly) ||
        isEditorViewing(editor)
      );
};

function PlateViewLite(props: PlateViewProps): React.ReactElement {
  const editor = useEditor();
  const sharedRef = usePlateEditableRef();
  const ctxInspect = useContext(EditorInspectorContext);
  const propsRef = useRef(props);
  const [session] = useState<{
    readonly internalEditableRef: { current: HTMLDivElement | null };
  }>(() => ({ internalEditableRef: { current: null } }));
  const handleRef = useRef<MountedEditorHandle | null>(null);
  const ownPortRef = useRef<unknown>(null);
  const autoFocusedRef = useRef(false);
  const [mountedEditable, setMountedEditable] = useState<HTMLElement | null>(
    null
  );
  const subViewState = useCallback(
    (cb: () => void) => subscribeEditorViewState(editor, cb),
    [editor]
  );
  const roSnap = () => computeEffectiveRo(editor, ownPortRef.current, props);
  const effectiveRo = useSyncExternalStore(subViewState, roSnap, roSnap);
  const roRef = useRef(effectiveRo);
  useInsertionEffect(() => {
    propsRef.current = props;
    roRef.current = effectiveRo;
  });
  const isClient = useSyncExternalStore(NOOP_SUB, RET_TRUE, RET_FALSE);
  const ssrHtml =
    !renderInitialEditableHtml || isClient || props.virtualize
      ? undefined
      : renderInitialEditableHtml(
          editor,
          props.root,
          undefined,
          new Map(),
          new Map<string, NodeKey>(),
          props,
          effectiveRo,
          undefined,
          false
        );

  const { attributes, placeholder, root, scrollContainer, style } = props;
  const nsf = resolveNodeSelectionFocusElement(props.nodeSelectionFocus);
  const isFocused = Boolean(
    isEditorFocused(editor) ||
    isTargetInEl(nsf, nsf?.ownerDocument?.activeElement)
  );

  useLayoutEffect(
    () =>
      subscribeEditorViewState(editor, () => {
        const el = session.internalEditableRef.current;
        if (!el) return;
        const f = Boolean(isEditorFocused(editor));
        el.setAttribute('data-editor-focused', String(f));
        if (f && !roRef.current) recoverFocusedSpacer(el);
      }),
    [editor, session]
  );

  const editableRefCallback = useCallback(
    (el: HTMLDivElement | null) => {
      const setRefs = (v: HTMLDivElement | null) => {
        assignRef(session.internalEditableRef, v);
        setMountedEditable(v ? v : (prev) => (prev === el ? null : prev));
        if (
          sharedRef &&
          (!root || root === 'main') &&
          (v || sharedRef.current === el)
        ) {
          sharedRef.current = v;
        }
        assignRef(propsRef.current.editableRef, v);
        assignRef(propsRef.current.ref, v);
      };
      setRefs(el);
      if (!el) return undefined;
      const ac = new AbortController();
      const on = (ty: string, fn: EventListener, capture = false) =>
        el.addEventListener(ty, fn, { capture, signal: ac.signal });
      on('compositionstart', () => setEditorViewComposing(editor, true), true);
      on('compositionend', () => setEditorViewComposing(editor, false));
      for (const n of NATIVE_EVS) {
        on(n.toLowerCase(), (e) =>
          (propsRef.current as Record<string, any>)[`on${n}`]?.(e)
        );
      }
      on('beforeinput', (e) => {
        if (
          propsRef.current.onDOMBeforeInput?.(e as InputEvent, { editor }) ===
          true
        ) {
          // native-override: caller onDOMBeforeInput explicitly handled the event
          e.preventDefault();
        }
      });
      const handle = mountEditor(el, editor, {
        ...propsRef.current,
        adopt: true,
        autoFocus: false,
        decorations: isFunction(propsRef.current.decorations)
          ? propsRef.current.decorations
          : undefined,
        extendedInput: extendedInputHost,
        extendHostPort: extendDomHostPort,
        inspect: propsRef.current.inspect ?? ctxInspect,
        readOnly: roRef.current,
        root,
        scrollContainer: propsRef.current.scrollContainer,
      });
      handleRef.current = handle;
      ownPortRef.current = editor.getPort(DOMHostPort);
      propsRef.current.onMounted?.(handle);
      return () => {
        ac.abort();
        setEditorViewComposing(editor, false);
        ownPortRef.current = null;
        setRefs(null);
        handleRef.current = null;
        propsRef.current.onMounted?.(null);
        handle.destroy();
      };
    },
    [ctxInspect, editor, root, session, sharedRef]
  );

  useLayoutEffect(() => {
    const handle = handleRef.current;
    if (!handle) return;
    handle.updateOptions?.({
      ...propsRef.current,
      decorations: isFunction(props.decorations)
        ? props.decorations
        : undefined,
      placeholder,
      readOnly: effectiveRo,
    });
  });

  useEffect(() => {
    const el = mountedEditable ?? session.internalEditableRef.current;
    const afEd = props.autoFocusOnEditable && !effectiveRo;
    if (!(props.autoFocus ?? afEd)) autoFocusedRef.current = false;
    else if (el && !autoFocusedRef.current) {
      autoFocusedRef.current = true;
      if (!isTargetInEl(el, el.ownerDocument.activeElement)) {
        if (afEd) {
          queueMicrotask(() => {
            if (session.internalEditableRef.current === el && !roRef.current) {
              propsRef.current.onAutoFocusEditable?.();
              el.focus({ preventScroll: true });
            }
          });
        } else el.focus();
      }
    }
  }, [
    effectiveRo,
    mountedEditable,
    props.autoFocus,
    props.autoFocusOnEditable,
    session,
  ]);

  const slots = getFacetByName<
    ReadonlyMap<string, ReadonlyArray<{ readonly component: unknown }>>
  >(editor.state.plugins, 'platejs:slot');
  const slotEl = (n: string) =>
    (slots?.get(n) ?? []).map(({ component: C }, i) =>
      createElement(C as React.ComponentType<any>, {
        editableRef: session.internalEditableRef,
        editor,
        key: `${n}:${i}`,
      })
    );

  const rawTab = props.tabIndex ?? attributes?.tabIndex;
  const baseStyle = props.disableDefaultStyles
    ? style
    : { ...DEFAULT_STYLE, ...style };
  const roAttr = effectiveRo ? 'true' : undefined;
  const divProps: Record<string, unknown> = {
    role: 'textbox',
    'aria-multiline': 'true',
    ...attributes,
    'aria-disabled': props.disabled ? 'true' : undefined,
    'aria-readonly': roAttr,
    className: withEditorClass(props.className),
    contentEditable: effectiveRo ? 'false' : 'true',
    ...(ssrHtml ? { dangerouslySetInnerHTML: ssrHtml } : {}),
    'data-editor': 'true',
    'data-editor-focused': String(isFocused),
    'data-editor-root': root ?? 'main',
    'data-placeholder': placeholder,
    'data-readonly': roAttr,
    ref: editableRefCallback,
    style:
      props.virtualize && !scrollContainer
        ? {
            maxHeight: `${props.viewportHeightPx ?? 600}px`,
            overflowY: 'auto',
            position: 'relative',
            ...baseStyle,
          }
        : baseStyle,
    suppressHydrationWarning: true,
    tabIndex:
      rawTab !== undefined && Number.isFinite(+rawTab) ? +rawTab : undefined,
  };
  for (const [k, val] of Object.entries(props)) {
    if (val !== undefined && DIV_FWD_RE.test(k)) divProps[k] = val;
  }

  const editableNode = React.createElement('div', divProps);
  const tree = createElement(
    Fragment,
    null,
    ...slotEl('beforeEditable'),
    editableNode,
    ...slotEl('afterEditable'),
    createElement(EditorReadOnlyContext.Provider, { value: effectiveRo }, null)
  );
  const wrapped = wrapProviders(
    [
      props.inspect && [EditorInspectorContext.Provider, props.inspect],
      [ViewEditableContext.Provider, mountedEditable],
    ],
    tree
  );
  return (slots?.get('wrapRoot') ?? []).reduceRight(
    (ch, { component: W }, i) =>
      createElement(W as React.ComponentType<any>, { editor, key: i }, ch),
    wrapped
  );
}

/** React host for one DOM editable and its keyed widget portals. */
export function PlateView(input: PlateViewProps): React.ReactElement {
  const ed = useContext(EditorContext);
  let Host =
    ((ed && EDITOR_INTERNALS.get(ed)?.reactViewHost) as
      | React.ComponentType<PlateViewProps>
      | undefined) || FULL_VIEW_HOOK.core;
  if (!Host && ed) {
    for (const tok of ed.state.plugins.facetValues.keys()) {
      const h = (
        tok as unknown as Record<
          symbol,
          React.ComponentType<PlateViewProps> | undefined
        >
      )[VIEW_HOST_FACET];
      if (h) {
        Host = h;
        break;
      }
    }
  }
  return createElement(Host || PlateViewLite, input);
}
