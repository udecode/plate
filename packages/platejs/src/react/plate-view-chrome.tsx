import type React from 'react';
import {
  type ComponentType,
  createElement,
  Fragment,
  type ReactElement,
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';

import {
  childrenGet,
  getEditableElement,
  isElementNode,
  isTextNode,
} from '../core';
import { isFunction, isObj, isString } from '../core/plugin-utils';
import { reviveEditorView } from '../core/scope';
import { elOf, isIdleEl, setRuntimeStyle } from '../dom/dom-tree';
import { inputFeatures } from '../dom/input/features';
import { hasScrollY, SCROLL_Y, scrollable } from '../dom/mount-scroll';
import { ignoreEditableDomMutations, observePrintMedia } from '../dom/observer';
import {
  collectPluginSlotComponents,
  EditorContext,
  EditorPresentationContext,
  subscribeCaretView,
} from './context';
import { findScrollContainer } from './dom-state';
import {
  type ChromeRuntime,
  getPortalContainerId,
  isEventOwnedByEditable,
  registerMountedRootEditable,
  syncAttrs,
  WidgetErrorBoundary,
} from './plate-view-shared';
import { createPortal } from './portal';
import type { Editor } from './types';
import { adaptUnknownWidget } from './unknown-widget';

const PH_STYLE: React.CSSProperties = {
  display: 'block',
  left: 0,
  maxWidth: '100%',
  overflowWrap: 'break-word',
  pointerEvents: 'none',
  position: 'absolute',
  right: 0,
  textDecoration: 'none',
  top: 0,
  userSelect: 'none',
  width: '100%',
};
const BLOCK_STYLE: React.CSSProperties = {
  display: 'block',
  inlineSize: '100%',
  maxInlineSize: '100%',
  verticalAlign: 'top',
};

const findPh = (r: HTMLElement | null) =>
  r?.querySelector<HTMLElement>('[data-editor-placeholder="true"]') ?? null;

export const defaultRenderPlaceholder = ({
  attributes,
  children,
}: Readonly<{
  attributes?: Record<string, unknown>;
  children?: ReactNode;
}>): ReactElement =>
  createElement(
    'span',
    { ...attributes, style: { ...(attributes?.style as any), opacity: 0.333 } },
    children
  );

const renderPh = (
  render: (props: any) => ReactNode,
  ref: (el: HTMLElement | null) => void,
  children: string
) =>
  render({
    attributes: {
      'aria-hidden': true,
      contentEditable: false,
      'data-editor-placeholder': true,
      ref,
      style: PH_STYLE,
      suppressContentEditableWarning: true,
    },
    children,
  });

function attachPhMeasure(
  host: HTMLElement | null,
  el: HTMLElement | null,
  disabled?: boolean
) {
  if (!host || !el || disabled) return null;
  const { minHeight } = host.style;
  const measure = () => {
    const { height } = el.getBoundingClientRect();
    const css = host.ownerDocument.defaultView?.getComputedStyle(host);
    const pad =
      css?.boxSizing === 'border-box'
        ? (Number.parseFloat(css.paddingTop) || 0) +
          (Number.parseFloat(css.paddingBottom) || 0)
        : 0;
    host.style.minHeight = height > 0 ? `${height + pad}px` : minHeight;
  };
  measure();
  const RO = el.ownerDocument?.defaultView?.ResizeObserver ?? ResizeObserver;
  const ro = typeof RO === 'function' ? new RO(measure) : null;
  ro?.observe(el);
  return () => {
    ro?.disconnect();
    host.style.minHeight = minHeight;
  };
}

function usePhMeasure(
  hostRef: React.RefObject<HTMLElement | null>,
  disabled?: boolean
) {
  const stopRef = useRef<(() => void) | null>(null);
  const detach = useCallback(() => {
    stopRef.current?.();
    stopRef.current = null;
  }, []);
  const attach = useCallback(
    (el: HTMLElement | null) => {
      detach();
      stopRef.current = attachPhMeasure(hostRef.current, el, disabled);
    },
    [detach, disabled, hostRef]
  );
  return [attach, detach, stopRef] as const;
}

export function PlaceholderPortalWrapper({
  children,
  disableDefaultStyles,
  placeholder,
  renderPlaceholder,
  showPlaceholder,
}: Readonly<{
  children?: ReactNode;
  disableDefaultStyles?: boolean;
  placeholder?: string;
  renderPlaceholder: (props: any) => ReactNode;
  showPlaceholder: boolean;
}>) {
  const boxRef = useRef<HTMLSpanElement | null>(null);
  const ancRef = useRef<HTMLSpanElement | null>(null);
  const [attach, detach, stopRef] = usePhMeasure(boxRef, disableDefaultStyles);
  useLayoutEffect(() => {
    if (!showPlaceholder) {
      detach();
      return undefined;
    }
    const found = !stopRef.current && findPh(ancRef.current);
    if (found) attach(found);
    return detach;
  }, [
    attach,
    detach,
    disableDefaultStyles,
    placeholder,
    showPlaceholder,
    stopRef,
  ]);
  const flag = showPlaceholder ? 'true' : undefined;
  return (
    <span
      data-editor-placeholder-container={flag}
      ref={boxRef}
      style={BLOCK_STYLE}
    >
      <span
        data-editor-placeholder-anchor={flag}
        ref={ancRef}
        style={{ ...BLOCK_STYLE, position: 'relative' }}
      >
        {children}
        {showPlaceholder && placeholder ? (
          <span
            contentEditable={false}
            data-foreign-surface="placeholder"
            style={{
              display: 'contents',
              pointerEvents: 'none',
              userSelect: 'none',
            }}
            suppressContentEditableWarning
          >
            {renderPh(renderPlaceholder, attach, placeholder)}
          </span>
        ) : null}
      </span>
    </span>
  );
}

function NativeBlockPlaceholderPortal({
  attachKey,
  disableDefaultStyles,
  editable,
  placeholder,
  renderPlaceholder,
}: Readonly<{
  attachKey?: string | number;
  disableDefaultStyles?: boolean;
  editable: HTMLElement;
  placeholder: string;
  renderPlaceholder: (props: any) => ReactNode;
}>) {
  const host = useMemo(() => {
    const el = editable.ownerDocument.createElement('span');
    el.contentEditable = 'false';
    syncAttrs(el, [
      ['data-editor-placeholder-anchor', 'true'],
      ['data-editor-root-chrome-ignore', 'true'],
      ['data-foreign-surface', 'placeholder'],
    ]);
    el.style.cssText =
      'display:block;pointer-events:none;position:absolute;user-select:none';
    return el;
  }, [editable]);
  const blockRef = useRef<HTMLElement | null>(null);
  const [attach, detach] = usePhMeasure(blockRef, disableDefaultStyles);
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
      ignoreEditableDomMutations(editable, () => host.remove());
      return undefined;
    }
    blockRef.current = first;
    const cs = first.ownerDocument.defaultView?.getComputedStyle?.(first);
    const rel = cs?.position === 'static';
    ignoreEditableDomMutations(editable, () => {
      if (rel) setRuntimeStyle(first, 'chrome', { position: 'relative' });
      Object.assign(host.style, {
        left: cs?.paddingLeft || '0px',
        right: cs?.paddingRight || '0px',
        top: cs?.paddingTop || '0px',
      });
      first.appendChild(host);
    });
    const found =
      findPh(host) ??
      (host.firstElementChild instanceof HTMLElement
        ? host.firstElementChild
        : null);
    if (found) attach(found);
    return () => {
      detach();
      ignoreEditableDomMutations(editable, () => {
        host.remove();
        if (rel) setRuntimeStyle(first, 'chrome', { position: null });
      });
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
  return createPortal(renderPh(renderPlaceholder, attach, placeholder), host);
}

const resolveScrollContainer = (
  el: HTMLElement,
  explicit: HTMLElement | null | undefined,
  virtualize: boolean
) => {
  if (explicit !== undefined) return explicit;
  if (!virtualize) return SCROLL_Y.test(el.style.overflowY) ? el : undefined;
  const f = findScrollContainer(el);
  if (f && f !== el && !isIdleEl(f, el.ownerDocument)) {
    return scrollable(el) ? el : f;
  }
  return scrollable(el) || hasScrollY(el) ? el : undefined;
};

const normSlot = (out: ReactNode): ReactNode =>
  Array.isArray(out)
    ? createElement(Fragment, null, ...out.map(normSlot))
    : out;

const SlotHost = ({
  Comp,
  editableRef,
  editor,
}: {
  readonly Comp: ComponentType<any>;
  readonly editableRef: React.RefObject<HTMLDivElement | null>;
  readonly editor: Editor;
}) =>
  isFunction(Comp) && !Comp.prototype?.isReactComponent
    ? normSlot((Comp as any)({ editableRef, editor }))
    : createElement(Comp, { editableRef, editor });

function CaretSlot(props: {
  readonly Comp: ComponentType<any>;
  readonly editableRef: React.RefObject<HTMLDivElement | null>;
  readonly editor: Editor;
}) {
  const store = useContext(EditorPresentationContext);
  const { editableRef, editor } = props;
  const sub = useCallback(
    (fn: () => void) => subscribeCaretView(editor, store, fn),
    [editor, store]
  );
  const view = useSyncExternalStore(
    sub,
    () => store?.resolveView(editor, undefined, editableRef.current) ?? editor,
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

const collectChromeSlots = (
  editor: Editor,
  editableRef: React.RefObject<HTMLDivElement | null>
) => {
  const [b, a, c] = (['beforeEditable', 'afterEditable', 'caret'] as const).map(
    (name) =>
      collectPluginSlotComponents(editor, name).map(
        ({ component: Comp, key }) =>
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
  return [b, a, c, collectPluginSlotComponents(editor, 'wrapContent')] as const;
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
    // native-override: route typing over all-void or all-deleted blocks into the model edit pipeline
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

const attachPreviewWriteGuard = (
  el: HTMLElement,
  previewRef: { readonly current: boolean },
  addListener: (
    target: EventTarget,
    type: string,
    fn: EventListener,
    capture?: boolean
  ) => void
) => {
  const onGuard = (ev: Event) => {
    if (!previewRef.current || !isEventOwnedByEditable(el, ev.target)) return;
    if (ev.type === 'keydown') {
      const { altKey, ctrlKey, key, metaKey } = ev as KeyboardEvent;
      if (!isString(key)) return;
      const mod = ctrlKey || metaKey;
      const low = key.toLowerCase();
      const editing =
        key === 'Backspace' ||
        key === 'Delete' ||
        key === 'Enter' ||
        (!mod && key.length === 1) ||
        (mod && !altKey && (low === 'x' || low === 'v')) ||
        (ctrlKey && !metaKey && !altKey && /^[hdkot]$/.test(low));
      if (!editing) return;
    } else if (ev.type === 'beforeinput') {
      const { inputType } = ev as InputEvent;
      if (
        !ev.cancelable ||
        inputType === 'historyUndo' ||
        inputType === 'historyRedo'
      ) {
        return;
      }
    }
    // native-override: block mutating keyboard/input/paste/cut/drop while preview projection is active
    ev.preventDefault();
  };
  for (const name of ['keydown', 'beforeinput', 'paste', 'cut', 'drop']) {
    addListener(el, name, onGuard, true);
  }
};

const isSingleEmptyDefaultBlock = (editor: Editor, root?: string): boolean => {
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
};

export const CHROME_RUNTIME: ChromeRuntime = {
  NativeBlockPlaceholderPortal,
  PlaceholderPortalWrapper,
  adaptUnknownWidget,
  attachEmptyDocInsert,
  attachPreviewWriteGuard,
  collectChromeSlots,
  defaultRenderPlaceholder,
  isSingleEmptyDefaultBlock,
  observePrintMedia,
  registerMountedRootEditable,
  resolveScrollContainer,
  reviveEditorView,
};
