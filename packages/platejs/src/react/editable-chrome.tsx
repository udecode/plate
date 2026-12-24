import React, {
  createElement,
  Fragment,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';

import {
  childrenGet,
  type Editor,
  getEditableElement,
  isElementNode,
  isTextNode,
} from '../core';
import { isObj, isString } from '../core/plugin-utils';
import { pathInsertChildren } from '../core/verbs/path-ops';
import { reviveEditorView } from '../core/view-local-ports';
import { inputFeatures } from '../dom/input/features';
import { hasScrollY, SCROLL_Y, scrollable } from '../dom/mount-scroll';
import { observePrintMedia } from '../dom/observer';
import {
  getEventTargetElement,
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
import {
  defaultRenderPlaceholder,
  findPlaceholderEl,
  PlaceholderPortalWrapper,
  renderPlaceholderEl,
  usePlaceholderMeasureRef,
} from './plate-view-overlay-primitives';
import {
  type EditableChromeAdapter,
  isStruckAuthoredNode,
  isTargetInEl,
} from './plate-view-shared';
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
    const prev = first.style.position;
    const rel = cs?.position === 'static';
    if (rel) Object.assign(first.style, { position: 'relative' });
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
      if (rel) Object.assign(first.style, { position: prev });
      blockRef.current = null;
    };
  }, [
    attach,
    attachKey,
    detach,
    disableDefaultStyles,
    editable,
    placeholder,
    host,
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
  typeof Comp === 'function' && !Comp.prototype?.isReactComponent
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

const renderPluginSlots: EditableChromeAdapter[6] = (editor, editableRef) => {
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
          key: `${key}:${Comp && (typeof Comp === 'object' || typeof Comp === 'function') ? getPortalContainerId(Comp) : 0}`,
        })
      )
    )
  );
  return [
    before,
    after,
    caret,
    collectPluginSlotComponents(editor, 'wrapContent', true),
  ] as const;
};

function isSingleEmptyDefaultBlock(
  editor: Editor,
  root: string | undefined
): boolean {
  const kids = childrenGet(editor, root);
  if (kids.length !== 1) return false;
  for (
    let cur = kids[0];
    isElementNode(cur) && !editor.state.schema.isVoid(cur.type);
  ) {
    if (
      cur.childRoot ||
      [cur.childRoots, cur.contentRoots].some(
        (m) => isObj(m) && Object.values(m).some((k) => isString(k) && k)
      )
    ) {
      return false;
    }
    const items = cur.children;
    if (items.length !== 1 || !isElementNode(items[0])) {
      return items.length > 0 && items.every((c) => isTextNode(c) && !c.text);
    }
    cur = items[0];
  }
  return false;
}

function stripStaticFallback(container: HTMLElement): void {
  for (const ch of [...container.childNodes]) {
    if (
      ch instanceof HTMLElement &&
      (ch.getAttribute('data-widget-static') === 'true' ||
        ch.hasAttribute('data-ext-ssr') ||
        (ch.tagName === 'SPAN' &&
          ch.hasAttribute('data-editor-external-text') &&
          ch.getAttribute('data-foreign-surface') === 'external-text' &&
          !ch.childNodes.length &&
          !isReactOwnedDomNode(ch)))
    ) {
      ch.remove();
    }
  }
}

function resolveScrollContainer(
  el: HTMLElement,
  explicit: HTMLElement | null | undefined,
  virtualize: boolean
) {
  if (explicit !== undefined) return explicit;
  if (!virtualize) return SCROLL_Y.test(el.style.overflowY) ? el : undefined;
  const doc = el.ownerDocument;
  for (
    let c = el.parentElement;
    c && c !== doc.body && c !== doc.documentElement;
    c = c.parentElement
  ) {
    if (hasScrollY(c)) return scrollable(el) ? el : c;
  }
  return scrollable(el) || hasScrollY(el) ? el : undefined;
}

const attachEmptyDocInsert = (
  el: HTMLElement,
  editor: Editor,
  root: string | undefined,
  normRoot: string | undefined,
  isBlocked: () => boolean,
  compRef: React.RefObject<boolean>,
  addListener: (
    target: EventTarget,
    type: string,
    fn: EventListener,
    capture?: boolean
  ) => void
) => {
  const handle = (ev: Event, text: string, origin: string, imm: boolean) => {
    if (
      !text ||
      ev.defaultPrevented ||
      isBlocked() ||
      !isEventOwnedByEditable(el, ev.target) ||
      getEventTargetElement(ev.target)?.closest(
        '[data-foreign-surface],[role="application"]'
      ) ||
      !childrenGet(editor, root).every(
        (b) =>
          (isElementNode(b) && editor.state.schema.isVoid(b.type)) ||
          isStruckAuthoredNode(b)
      )
    ) {
      return;
    }
    // native-override: route insertion into empty or void-only document through model transaction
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
          )
        ) {
          return;
        }
        if (tx.children(normRoot).length) return;
        pathInsertChildren(
          tx,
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

const cleanupActivity: EditableChromeAdapter[2] = (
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
  // React 19 runs ref cleanup before detaching; distinguish true unmounts from <Activity mode="hidden">.
  queueMicrotask(() => {
    if (el.isConnected) return;
    el.replaceChildren();
    const a = doc.activeElement;
    if (
      focused &&
      evRoot?.isConnected &&
      typeof FocusEvent === 'function' &&
      (!a || a === doc.body || a === doc.documentElement)
    ) {
      evRoot.dispatchEvent(new FocusEvent('focusout', { bubbles: false }));
    }
    if (isCurrentGen()) {
      setAct([null, new Map(), undefined]);
      resetPortals(false);
    }
  });
};

export const contentChromeAdapter = [
  NativeBlockPlaceholderPortal,
  attachEmptyDocInsert,
  cleanupActivity,
  defaultRenderPlaceholder,
  isSingleEmptyDefaultBlock,
  registerMountedRootEditable,
  renderPluginSlots,
  resolveScrollContainer,
  reviveEditorView,
] as const satisfies EditableChromeAdapter;

export const editableChromeAdapter: EditableChromeAdapter = [
  ...contentChromeAdapter,
  PlaceholderPortalWrapper,
  notifyRootFocusListeners,
  observePrintMedia,
  stripStaticFallback,
];
