import type React from 'react';
import {
  createElement,
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';

import {
  childrenGet,
  type Editor,
  getEditableElement,
  isElementNode,
  isTextNode,
  type NodeKey,
  nodeKey,
} from '../core';
import { isFunction, isObj, isString } from '../core/plugin-utils';
import { reviveEditorView } from '../core/view-local-ports';
import {
  elOf,
  getAttr,
  hasAttr,
  isIdleEl,
  setRuntimeStyle,
} from '../dom/dom-tree';
import { inputFeatures } from '../dom/input/features';
import { hasScrollY, SCROLL_Y, scrollable } from '../dom/mount-scroll';
import { observePrintMedia } from '../dom/observer';
import {
  isEventOwnedByEditable,
  notifyRootFocusListeners,
  registerMountedRootEditable,
} from '../dom/roots/state';
import {
  collectPluginSlotComponents,
  EditorContext,
  EditorPresentationContext,
  subscribeCaretView,
} from './context';
import { findScrollContainer, NOOP } from './dom-state';
import {
  defaultRenderPlaceholder,
  findPlaceholderEl,
  PlaceholderPortalWrapper,
  renderPlaceholderEl,
  usePlaceholderMeasureRef,
} from './plate-view-overlay-primitives';
import { type EditableChromeAdapter, isTargetInEl } from './plate-view-shared';
import { isReactOwnedDomNode } from './widget-host';
import { getPortalContainerId, WidgetErrorBoundary } from './widget-portals';

function NativeBlockPlaceholderPortal({
  attachKey,
  disableDefaultStyles,
  editable,
  placeholder,
  renderPlaceholder,
}: {
  readonly attachKey?: string | number;
  readonly disableDefaultStyles?: boolean;
  readonly editable: HTMLElement;
  readonly placeholder: string;
  readonly renderPlaceholder: (props: any) => React.ReactNode;
}) {
  const host = useMemo(() => {
    const el = editable.ownerDocument.createElement('span');
    el.contentEditable = 'false';
    el.setAttribute('data-editor-placeholder-anchor', 'true');
    el.setAttribute('data-foreign-surface', 'placeholder');
    el.style.cssText =
      'display:block;pointer-events:none;position:absolute;user-select:none';
    return el;
  }, [editable]);
  const blockRef = useRef<HTMLElement | null>(null);
  const [attach, detach] = usePlaceholderMeasureRef(
    blockRef,
    disableDefaultStyles
  );
  useLayoutEffect(() => () => host.remove(), [host]);
  useLayoutEffect(() => {
    const first =
      editable.querySelector<HTMLElement>(
        ':scope > [data-editor-node="element"],:scope > [data-editor-widget="element"]'
      ) ??
      (editable.firstElementChild instanceof HTMLElement
        ? editable.firstElementChild
        : null);
    if (!first?.isConnected) {
      blockRef.current = null;
      host.remove();
      return undefined;
    }
    blockRef.current = first;
    const cs = first.ownerDocument.defaultView?.getComputedStyle?.(first);
    const rel = cs?.position === 'static';
    if (rel) setRuntimeStyle(first, 'chrome', { position: 'relative' });
    Object.assign(host.style, {
      left: cs?.paddingLeft || '0px',
      right: cs?.paddingRight || '0px',
      top: cs?.paddingTop || '0px',
    });
    first.appendChild(host);
    const found =
      findPlaceholderEl(host) ??
      (host.firstElementChild instanceof HTMLElement
        ? host.firstElementChild
        : null);
    if (found) attach(found);
    return () => {
      detach();
      host.remove();
      if (rel) setRuntimeStyle(first, 'chrome', { position: null });
      blockRef.current = null;
    };
  }, [
    attach,
    attachKey,
    detach,
    disableDefaultStyles,
    editable,
    host,
    placeholder,
  ]);
  return createPortal(
    renderPlaceholderEl(renderPlaceholder, attach, placeholder),
    host
  );
}

const normSlot = (out: React.ReactNode): React.ReactNode =>
  Array.isArray(out)
    ? createElement(Fragment, null, ...out.map(normSlot))
    : out;

interface SlotProps {
  readonly Comp: React.ComponentType<any>;
  readonly editableRef: React.RefObject<HTMLDivElement | null>;
  readonly editor: Editor;
}

const SlotHost = ({ Comp, editableRef, editor }: SlotProps) =>
  isFunction(Comp) && !Comp.prototype?.isReactComponent
    ? normSlot((Comp as any)({ editableRef, editor }))
    : createElement(Comp, { editableRef, editor });

function CaretSlot(props: SlotProps) {
  const store = useContext(EditorPresentationContext);
  const { editableRef, editor } = props;
  const sub = useCallback(
    (fn: () => void) => subscribeCaretView(editor, store, fn),
    [editor, store]
  );
  const view = useSyncExternalStore(
    sub,
    () =>
      store
        ? store.resolveView(editor, undefined, editableRef.current)
        : editor,
    () => editor
  );
  if (!store) return createElement(SlotHost, props);
  return createElement(
    EditorContext.Provider,
    { value: view },
    createElement(
      SlotHost,
      view === editor
        ? props
        : {
            Comp: props.Comp,
            editableRef: {
              current: getEditableElement(view) as HTMLDivElement | null,
            },
            editor: view,
          }
    )
  );
}

const renderPluginSlots = (
  editor: Editor,
  editableRef: React.RefObject<HTMLDivElement | null>
) => {
  const [before, after, caret] = (
    ['beforeEditable', 'afterEditable', 'caret'] as const
  ).map((name) =>
    collectPluginSlotComponents(editor, name).map(({ component: Comp, key }) =>
      createElement(
        WidgetErrorBoundary,
        { key },
        createElement(name === 'caret' ? CaretSlot : SlotHost, {
          Comp,
          editableRef,
          editor,
          key: `${key}:${getPortalContainerId(Comp)}`,
        })
      )
    )
  );
  return [
    before,
    after,
    caret,
    collectPluginSlotComponents(editor, 'wrapContent'),
  ] as const;
};

function isSingleEmptyDefaultBlock(editor: Editor, root?: string): boolean {
  const kids = childrenGet(editor, root);
  if (kids.length !== 1) return false;
  for (
    let cur = kids[0];
    isElementNode(cur) && !editor.state.schema.isVoid(cur.type);
    cur = cur.children[0]
  ) {
    if (
      cur.childRoot ||
      [cur.childRoots, cur.contentRoots].some(
        (m) => isObj(m) && Object.values(m).some((k) => isString(k) && k)
      )
    ) {
      return false;
    }
    if (cur.children.length !== 1 || !isElementNode(cur.children[0])) {
      return (
        cur.children.length > 0 &&
        cur.children.every((c) => isTextNode(c) && !c.text)
      );
    }
  }
  return false;
}

const stripStaticFallback = (container: HTMLElement) => {
  for (const ch of [...container.childNodes]) {
    if (
      ch instanceof HTMLElement &&
      (getAttr(ch, 'data-widget-static') === 'true' ||
        hasAttr(ch, 'data-ext-ssr') ||
        (ch.tagName === 'SPAN' &&
          hasAttr(ch, 'data-editor-external-text') &&
          getAttr(ch, 'data-foreign-surface') === 'external-text' &&
          !ch.childNodes.length &&
          !isReactOwnedDomNode(ch)))
    ) {
      ch.remove();
    }
  }
};

const resolveScrollContainer = (
  el: HTMLElement,
  explicit: HTMLElement | null | undefined,
  virtualize: boolean
) => {
  if (explicit !== undefined) return explicit;
  if (!virtualize) return SCROLL_Y.test(el.style.overflowY) ? el : undefined;
  const found = findScrollContainer(el);
  return found && found !== el && !isIdleEl(found, el.ownerDocument)
    ? scrollable(el)
      ? el
      : found
    : scrollable(el) || hasScrollY(el)
      ? el
      : undefined;
};

const attachEmptyDocInsert = (
  el: HTMLElement,
  editor: Editor,
  root: string | undefined,
  normRoot: string | undefined,
  isBlocked: () => boolean,
  compRef: { readonly current: boolean },
  addListener: (
    target: HTMLElement,
    type: string,
    listener: (ev: Event) => void
  ) => void
) => {
  const handle = (ev: Event, text: string, origin: string, imm: boolean) => {
    if (
      !text ||
      ev.defaultPrevented ||
      isBlocked() ||
      !isEventOwnedByEditable(el, ev.target) ||
      elOf(ev.target)?.closest('[data-foreign-surface],[role="application"]') ||
      !childrenGet(editor, root).every(
        (b) =>
          (isElementNode(b) && editor.state.schema.isVoid(b.type)) ||
          (isObj(b) &&
            Array.isArray(b.authored) &&
            b.authored.some((m) => isObj(m) && m.kind === 'delete'))
      )
    ) {
      return;
    }
    // native-override: void-only or deleted root intercepts text insert to create an editable paragraph
    ev.preventDefault();
    if (imm) ev.stopImmediatePropagation();
    editor.tx(
      (tx) => {
        if (
          inputFeatures(editor).applyModelEdit?.(
            editor,
            tx,
            tx.selection(),
            text,
            origin,
            normRoot
          ) ||
          tx.children(normRoot).length
        ) {
          return;
        }
        tx.insertNodes(
          [],
          0,
          [{ children: [{ text }], type: 'paragraph' }],
          normRoot
        );
        const pt = { offset: text.length, path: [0, 0] };
        tx.setSelection({
          anchor: pt,
          focus: pt,
          kind: 'text',
          ...(normRoot && { root: normRoot }),
        });
      },
      { origin }
    );
  };
  addListener(el, 'beforeinput', (raw) => {
    const ie = raw as InputEvent;
    if (
      !compRef.current &&
      ie.inputType === 'insertText' &&
      isString(ie.data)
    ) {
      handle(ie, ie.data, 'input:insertText', true);
    }
  });
  addListener(el, 'paste', (raw) => {
    const cd = (raw as ClipboardEvent).clipboardData;
    if (!(cd?.getData('text/html') ?? '').includes('data-editor-fragment=')) {
      handle(raw, cd?.getData('text/plain') ?? '', 'clipboard:paste', false);
    }
  });
};

const cleanupActivity: EditableChromeAdapter[1] = (
  editor,
  el,
  root,
  finalize,
  getHoles,
  isCurrentGen,
  resetPortals,
  setAct
) => {
  const keep = el.isConnected;
  if (keep) setAct([editor, new Map(getHoles()), root]);
  const doc = el.ownerDocument;
  const focused = isTargetInEl(el, doc.activeElement);
  let evRoot: Node | null = null;
  for (let c = focused ? el.parentNode : null; c && !evRoot; c = c.parentNode) {
    if (
      Object.keys(c).some((k) =>
        /^(_reactListening|__reactContainer\$)/.test(k)
      )
    ) {
      evRoot = c;
    }
  }
  finalize();
  if (!keep) {
    el.replaceChildren();
    resetPortals(true);
    return;
  }
  queueMicrotask(() => {
    if (el.isConnected) return;
    el.replaceChildren();
    if (
      focused &&
      evRoot?.isConnected &&
      typeof FocusEvent === 'function' &&
      isIdleEl(doc.activeElement, doc)
    ) {
      evRoot.dispatchEvent(new FocusEvent('focusout', { bubbles: false }));
    }
    if (isCurrentGen()) {
      setAct([null, new Map(), undefined]);
      resetPortals(false);
    }
  });
};

const EMPTY_SLOTS = [[], [], [], []] as const;

function ChromeSync({
  onBump,
  session,
}: Readonly<{ onBump: () => void; session: any }>): null {
  const {
    chromeBox,
    editor,
    internalEditableRef,
    isPrinting,
    mountedEditable,
    props,
    renderTick,
    setIsPrinting,
  } = session;
  const {
    disableDefaultStyles,
    editableChrome,
    isNestedContentRoot = false,
    placeholder,
    renderPlaceholder,
    root,
    virtualize,
  } = props;
  const hasPh =
    isFunction(renderPlaceholder) ||
    (isString(placeholder) && placeholder.length > 0);
  const [composingPh, setComposingPh] = useState(false);
  useEffect(
    () =>
      virtualize ? editableChrome?.[10]?.(window, setIsPrinting) : undefined,
    [editableChrome, setIsPrinting, virtualize]
  );
  const emptySnap = () => hasPh && isSingleEmptyDefaultBlock(editor, root);
  const subEmpty = useCallback(
    (fn: () => void) =>
      hasPh
        ? editor.subscribe((c: any) => {
            if (c.docChanged || c.sessionSwapped) {
              fn();
              onBump();
            }
          })
        : NOOP,
    [editor, hasPh, onBump]
  );
  const isEmpty = useSyncExternalStore(subEmpty, emptySnap, emptySnap);
  const kit = editor.state.plugins;
  const [before, after, caret, wrap] = useMemo(
    () =>
      isNestedContentRoot
        ? EMPTY_SLOTS
        : renderPluginSlots(editor, internalEditableRef),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- kit and renderTick invalidate cached slot render output.
    [editor, internalEditableRef, isNestedContentRoot, kit, renderTick]
  );
  const showPh = Boolean(placeholder && isEmpty && !composingPh);
  const firstBlock = hasPh ? childrenGet(editor, root)[0] : undefined;
  const firstKey = firstBlock ? nodeKey(editor, firstBlock, root) : null;
  const resolvedRenderPh = isFunction(renderPlaceholder)
    ? renderPlaceholder
    : defaultRenderPlaceholder;
  chromeBox.v = [
    before,
    after,
    caret,
    wrap,
    showPh,
    isPrinting,
    (next: boolean) => {
      setComposingPh(next);
      onBump();
    },
    () =>
      showPh && mountedEditable && placeholder
        ? createElement(NativeBlockPlaceholderPortal, {
            attachKey: `${root ?? 'main'}:${renderTick}`,
            disableDefaultStyles,
            editable: mountedEditable,
            key: `__native-block-placeholder__:${root ?? 'main'}`,
            placeholder,
            renderPlaceholder: resolvedRenderPh,
          })
        : null,
    (key: NodeKey, node: unknown, ownsPh: boolean) =>
      hasPh &&
      (ownsPh || Boolean(editableChrome?.[8])) &&
      firstBlock &&
      ((firstKey !== null && key === firstKey) || node === firstBlock)
        ? {
            disableDefaultStyles,
            placeholder,
            renderPlaceholder: resolvedRenderPh,
            showPlaceholder: showPh,
          }
        : undefined,
  ];
  useLayoutEffect(
    () => () => {
      chromeBox.v = null;
    },
    [chromeBox]
  );
  return null;
}

export const contentChromeAdapter = [
  attachEmptyDocInsert,
  cleanupActivity,
  defaultRenderPlaceholder,
  isSingleEmptyDefaultBlock,
  registerMountedRootEditable,
  resolveScrollContainer,
  reviveEditorView,
  ChromeSync,
] as const satisfies EditableChromeAdapter;

export const editableChromeAdapter: EditableChromeAdapter = [
  attachEmptyDocInsert,
  cleanupActivity,
  defaultRenderPlaceholder,
  isSingleEmptyDefaultBlock,
  registerMountedRootEditable,
  resolveScrollContainer,
  reviveEditorView,
  ChromeSync,
  PlaceholderPortalWrapper,
  notifyRootFocusListeners,
  observePrintMedia,
  stripStaticFallback,
];
