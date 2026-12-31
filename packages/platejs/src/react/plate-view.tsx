/** @jsxRuntime automatic */
import {
  type ComponentType,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type HTMLAttributes,
  memo,
  type ReactNode,
  useCallback,
  useContext,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';

import { markupOf } from '#react-markup-source';

import { drawNode } from '../core/draw';
import type { Editor } from '../core/editor';
import {
  componentFacet,
  type NodeWrapperEntry,
  nodeWrapperFacet,
  slotFacet,
} from '../core/facets';
import { dispatchMountedDomEvent } from '../core/mounted';
import { selectionOf, span } from '../core/read';
import {
  type DOMSpec,
  type ElementNode,
  isElementNode,
  type NodeJSON,
  type NodeKey,
} from '../core/types';
import { type Mounted, mountEditor, type MountOptions } from '../dom/mount';
import type { NodeView } from '../kernel/view/types';
import {
  type NodeScope,
  NodeContext,
  usePlugins,
  useScope,
  ViewContext,
} from './context';
import { createSlots, type Slot } from './slots';

/** What a component gets that draws an element. */
export interface NodeViewProps<E extends NodeJSON = ElementNode> {
  readonly editor: Editor;
  readonly element: E;
  readonly nodeKey: NodeKey;
  /** The content of the element, for the component to put somewhere. Null for one without content. */
  readonly children: ReactNode;
}
/** What a component gets that draws a widget. */
export interface WidgetProps {
  readonly editor: Editor;
  /** The key of the decoration, such as `cursor:ann`. */
  readonly widget: string;
}
/** What a component around, before or after a view gets. */
export interface SlotProps {
  readonly editor: Editor;
  /** The view, or null while it is not on the page. */
  readonly mounted: Mounted | null;
  readonly children?: ReactNode;
}

function Content({ dom }: { dom: HTMLElement }) {
  const mounted = useContext(ViewContext)?.mounted;
  const adopt = useCallback(
    (into: HTMLElement | null) => {
      if (into) mounted?.view.adopt(into, dom);
    },
    [dom, mounted]
  );
  return <span ref={adopt} style={{ display: 'contents' }} />;
}
/**
 * Draws the rows of a table right in the `<tbody>` that a component puts its `children` in. A table section holds only
 * rows, so an element around them is not valid there.
 */
function Rows({ dom }: { dom: HTMLElement }) {
  const view = useContext(ViewContext)?.mounted?.view;
  const [host, setHost] = useState<HTMLElement | null>(null);
  const find = useCallback((marker: HTMLElement | null) => {
    if (marker) setHost(marker.parentElement);
  }, []);
  useLayoutEffect(() => {
    if (!host || !view) return undefined;
    const home = dom.parentElement;
    view.slice(dom, [{ host, from: 0, to: Infinity }]);
    // Without its rows it is a stray section beside the table.
    dom.remove();
    return () => {
      home?.append(dom);
      view.slice(dom, []);
    };
  }, [dom, host, view]);
  // The marker goes away once it has shown the section, because styles count the rows.
  return host ? null : <template ref={find} />;
}
const contentOf = (dom: HTMLElement) =>
  dom.localName === 'tbody' ? <Rows dom={dom} /> : <Content dom={dom} />;
/** The tag of the element that holds the content of a drawn node. */
function holeTag(spec: DOMSpec): string | undefined {
  for (const child of spec.children ?? [0]) {
    if (child === 0) return spec.tag;
    const tag = typeof child === 'object' ? holeTag(child) : undefined;
    if (tag) return tag;
  }
  return undefined;
}
function matchNodeWrappers(
  wrappers: readonly NodeWrapperEntry[],
  editor: Editor,
  element: ElementNode,
  nodeKey: NodeKey
) {
  const matched: Array<NonNullable<ReturnType<NodeWrapperEntry['wrap']>>> = [];
  for (const entry of wrappers) {
    if (entry.targets && !entry.targets.includes(element.type)) continue;
    const fn = entry.wrap({ editor, element, nodeKey });
    if (fn) matched.push(fn);
  }
  return matched;
}

function hasNodeWrapper(
  wrappers: readonly NodeWrapperEntry[],
  editor: Editor,
  element: ElementNode,
  nodeKey: NodeKey
): boolean {
  for (const entry of wrappers) {
    if (entry.targets && !entry.targets.includes(element.type)) continue;
    if (entry.wrap({ editor, element, nodeKey })) return true;
  }
  return false;
}

function PortalView({
  slot,
  editor,
  Component,
  wrappers,
}: {
  slot: Slot;
  editor: Editor;
  Component?: ComponentType<NodeViewProps>;
  wrappers: readonly NodeWrapperEntry[];
}) {
  const element = useSyncExternalStore(
    slot.subscribe,
    slot.read,
    slot.read
  ) as ElementNode;
  const { key, host, contentDOM: content } = slot.view;
  const nodeKey = key as NodeKey;
  const scope = useMemo<NodeScope>(
    () => ({ key: nodeKey, content, slices: new Set() }),
    [nodeKey, content]
  );
  let body: ReactNode = Component ? (
    <Component editor={editor} element={element} nodeKey={nodeKey}>
      {content && contentOf(content)}
    </Component>
  ) : (
    content && contentOf(content)
  );
  if (wrappers.length > 0 && isElementNode(element)) {
    for (const Wrapper of matchNodeWrappers(
      wrappers,
      editor,
      element,
      nodeKey
    )) {
      body = Wrapper({
        children: body,
        editor,
        element,
        nodeKey,
      }) as ReactNode;
    }
  }
  return createPortal(<NodeContext value={scope}>{body}</NodeContext>, host);
}
const Portal =
  /*#__PURE__*/
  memo(PortalView);

/** Props configuring the mounted contenteditable `<PlateView>` editor surface. */
export interface PlateViewProps
  extends
    Omit<MountOptions, 'drawn' | 'spec' | 'portal' | 'scope'>,
    Omit<HTMLAttributes<HTMLDivElement>, 'children' | 'placeholder'> {
  /** Puts the caret into the editor when it comes on the page. */
  readonly autoFocus?: boolean;
  /** Gives the view once it is on the page, and null when it is gone. */
  readonly onMount?: (mounted: Mounted | null) => void;
}
const STYLE: CSSProperties = {
  outline: 'none',
  overflowWrap: 'break-word',
  position: 'relative',
  whiteSpace: 'pre-wrap',
};
const DELEGATED_DRAG_EVENTS: ReadonlySet<string> =
  /*#__PURE__*/
  new Set(['dragover', 'drop', 'dragleave']);

function wrapNativeDragEvent(
  event: Event,
  currentTarget: HTMLDivElement
): ReactDragEvent<HTMLDivElement> {
  let stopped = false;
  return {
    bubbles: event.bubbles,
    cancelable: event.cancelable,
    currentTarget,
    dataTransfer: (event as DragEvent).dataTransfer,
    defaultPrevented: event.defaultPrevented,
    eventPhase: event.eventPhase,
    isDefaultPrevented: () => event.defaultPrevented,
    isPropagationStopped: () => stopped,
    isTrusted: event.isTrusted,
    nativeEvent: event as DragEvent,
    persist() {},
    preventDefault() {
      // native-override: caller drag prop handler invoked preventDefault on a portaled node
      event.preventDefault();
    },
    stopPropagation() {
      stopped = true;
      event.stopPropagation();
    },
    target: event.target as EventTarget,
    timeStamp: event.timeStamp,
    type: event.type,
  } as unknown as ReactDragEvent<HTMLDivElement>;
}

function renderStaticNodes(
  editor: Editor,
  components: ReadonlyMap<string, unknown>,
  wrappers: readonly NodeWrapperEntry[],
  nodes: readonly NodeJSON[],
  path: string
): ReactNode {
  let seq = 0;
  const rendered: ReactNode[] = [];
  for (const node of nodes) {
    seq += 1;
    if (!isElementNode(node)) {
      rendered.push(node.text);
      continue;
    }
    const elemId =
      typeof node.id === 'string' && node.id.length > 0
        ? node.id
        : `${path}.${seq}`;
    const children = renderStaticNodes(
      editor,
      components,
      wrappers,
      node.children,
      elemId
    );
    const Component = components.get(node.type) as
      | ComponentType<NodeViewProps>
      | undefined;
    const nodeKey = elemId as NodeKey;
    const matched =
      wrappers.length > 0
        ? matchNodeWrappers(wrappers, editor, node, nodeKey)
        : [];
    let body: ReactNode;
    if (Component) {
      const scope: NodeScope = {
        content: null,
        key: nodeKey,
        slices: new Set(),
      };
      body = (
        <NodeContext key={elemId} value={scope}>
          <Component editor={editor} element={node} nodeKey={nodeKey}>
            {children}
          </Component>
        </NodeContext>
      );
    } else {
      const drawn = drawNode(editor, node);
      const Tag = drawn.tag as 'div';
      const isVoid = editor.state.schema.nodes[node.type]?.void;
      body = isVoid ? <Tag key={elemId} /> : <Tag key={elemId}>{children}</Tag>;
    }
    for (const Wrapper of matched) {
      body = Wrapper({
        children: body,
        editor,
        element: node,
        nodeKey,
      }) as ReactNode;
    }
    rendered.push(body);
  }
  return rendered;
}

/** The host of a view, with the components that draw into it. */
function Editable({
  root,
  rootKind,
  readOnly,
  placeholder,
  virtual,
  autoFocus,
  onMount,
  onDragLeave,
  onDragOver,
  onDrop,
  onKeyDown,
  style,
  ...props
}: PlateViewProps) {
  const scope = useScope();
  const { editor } = scope;
  (
    globalThis as {
      __EDITOR_REACT_RENDER_PROFILER__?: {
        record: (event: { kind: string }) => void;
      };
    }
  ).__EDITOR_REACT_RENDER_PROFILER__?.record({ kind: 'editable' });
  const host = useRef<HTMLDivElement>(null);
  const mounted = useRef<Mounted | null>(null);
  const portalHosts = useRef<Set<HTMLElement>>(new Set());
  const handledDragEvents = useRef<WeakSet<Event>>(new WeakSet());
  const dragProps = useRef({ onDragLeave, onDragOver, onDrop });
  useLayoutEffect(() => {
    dragProps.current = { onDragLeave, onDragOver, onDrop };
  });
  const [slots] = useState(createSlots);
  const compiledPlugins = usePlugins(editor);
  const editorReadOnly = useSyncExternalStore(
    editor.onConfigure,
    () => editor.readOnly,
    () => editor.readOnly
  );
  const isReadOnly = Boolean(readOnly || editorReadOnly);
  const components = compiledPlugins.getFacet(componentFacet);
  const wrappers = compiledPlugins.getFacet(nodeWrapperFacet);
  // Only a wrapper that names no types can want any element.
  const drawnTypes = useMemo(
    () =>
      wrappers.every(({ targets }) => targets)
        ? new Set([
            ...components.keys(),
            ...wrappers.flatMap(({ targets = [] }) => targets),
          ])
        : undefined,
    [components, wrappers]
  );
  // React leaves the content alone as long as it gets the same object.
  const [html] = useState(() => ({ __html: markupOf(editor, root) }));
  const options = useMemo<MountOptions>(
    () => ({
      root,
      rootKind,
      readOnly,
      placeholder,
      scope,
      delegateEvents: DELEGATED_DRAG_EVENTS,
      drawn: drawnTypes,
      spec(node, key): DOMSpec | null {
        if (!isElementNode(node)) return null;
        const hasComp = components.has(node.type);
        const hasWrap =
          !hasComp &&
          wrappers.length > 0 &&
          typeof key === 'string' &&
          hasNodeWrapper(wrappers, editor, node, key);
        if (!hasComp && !hasWrap) return null;
        const { inline, void: isVoid } =
          editor.state.schema.nodes[node.type] ?? {};
        const drawn = drawNode(editor, node);
        const box = inline ? 'span' : 'div';
        // A row of a table only holds cells, and a table only holds rows.
        const tag = /^t[dh]$/.test(drawn.tag) ? drawn.tag : box;
        const inner = /^(table|tbody)$/.test(holeTag(drawn) ?? '')
          ? 'tbody'
          : box;
        const children = isVoid ? [] : [{ tag: inner, children: [0] as const }];
        return { ...drawn, tag, children };
      },
      portal(view) {
        const { key } = view;
        const node =
          typeof key === 'string' ? editor.doc.node(key)?.value : null;
        const name = node ? node.type : nameOf(key);
        const hasComp = components.has(name ?? '');
        const hasWrap =
          !hasComp &&
          wrappers.length > 0 &&
          typeof key === 'string' &&
          node !== null &&
          isElementNode(node) &&
          hasNodeWrapper(wrappers, editor, node, key);
        if (!hasComp && !hasWrap) return null;
        const handle = slots.open(view, node ?? null);
        portalHosts.current.add(view.host);
        return {
          update(next) {
            handle.update(next);
          },
          destroy() {
            portalHosts.current.delete(view.host);
            handle.destroy();
          },
        };
      },
    }),
    [
      editor,
      scope,
      slots,
      components,
      wrappers,
      drawnTypes,
      root,
      rootKind,
      readOnly,
      placeholder,
    ]
  );
  useLayoutEffect(() => mounted.current?.update(options), [options]);
  const portalDragLife = useRef<AbortController | null>(null);
  const start = useEffectEvent((element: HTMLDivElement) => {
    const now = mountEditor(element, editor, { ...options, virtual });
    mounted.current = now;
    const ac = new AbortController();
    portalDragLife.current = ac;
    const isPortalTarget = (target: EventTarget | null) => {
      if (!(target instanceof Node)) return false;
      for (const container of portalHosts.current) {
        if (container.contains(target)) return true;
      }
      return false;
    };
    const onNativeDrag =
      (
        name: 'dragover' | 'drop' | 'dragleave',
        propKey: 'onDragOver' | 'onDrop' | 'onDragLeave'
      ) =>
      (event: Event) => {
        if (
          handledDragEvents.current.has(event) ||
          !isPortalTarget(event.target)
        ) {
          return;
        }
        handledDragEvents.current.add(event);
        const handler = dragProps.current[propKey];
        if (handler) {
          handler(wrapNativeDragEvent(event, element));
        }
        if (!event.defaultPrevented && mounted.current) {
          dispatchMountedDomEvent(mounted.current, name, event);
        }
      };
    element.addEventListener(
      'dragover',
      onNativeDrag('dragover', 'onDragOver'),
      { signal: ac.signal }
    );
    element.addEventListener('drop', onNativeDrag('drop', 'onDrop'), {
      signal: ac.signal,
    });
    element.addEventListener(
      'dragleave',
      onNativeDrag('dragleave', 'onDragLeave'),
      { signal: ac.signal }
    );
    onMount?.(now);
    if (autoFocus) now.view.focus();
  });
  const end = useEffectEvent(() => {
    portalDragLife.current?.abort();
    portalDragLife.current = null;
    portalHosts.current.clear();
    mounted.current?.destroy();
    mounted.current = null;
    onMount?.(null);
  });
  const isVirtual = !!virtual;
  useLayoutEffect(() => {
    if (host.current) start(host.current);
    const applied = new Set<HTMLElement>();
    const syncNodeSelectionMode = () => {
      const sel = selectionOf(editor);
      if (!applied.size && sel?.kind !== 'node') return;
      const rootEl = host.current;
      const next = new Set<HTMLElement>();
      if (rootEl && sel?.kind === 'node') {
        for (const key of sel.keys) {
          const escaped = String(key).replace(/["\\]/g, '\\$&');
          const el = rootEl.querySelector<HTMLElement>(
            `[data-editor-node-key="${escaped}"]`
          );
          if (el) next.add(el);
        }
      }
      for (const el of applied) {
        if (!next.has(el)) {
          el.removeAttribute('data-editor-selection-mode');
          applied.delete(el);
        }
      }
      for (const el of next) {
        if (!applied.has(el)) {
          el.setAttribute('data-editor-selection-mode', 'node');
          applied.add(el);
        }
      }
    };
    syncNodeSelectionMode();
    const unsub = editor.subscribe(syncNodeSelectionMode);
    return () => {
      unsub();
      for (const el of applied) {
        el.removeAttribute('data-editor-selection-mode');
      }
      applied.clear();
      end();
    };
  }, [editor, scope, root, rootKind, isVirtual]);
  const handleReactDrag = (
    name: 'dragover' | 'drop' | 'dragleave',
    handler: PlateViewProps['onDrop'],
    event: ReactDragEvent<HTMLDivElement>
  ) => {
    if (handledDragEvents.current.has(event.nativeEvent)) return;
    handledDragEvents.current.add(event.nativeEvent);
    handler?.(event);
    if (
      !event.isDefaultPrevented() &&
      !event.nativeEvent.defaultPrevented &&
      mounted.current
    ) {
      dispatchMountedDomEvent(mounted.current, name, event.nativeEvent);
    }
  };
  const open = useSyncExternalStore(slots.subscribe, slots.read, slots.read);
  if (
    typeof document === 'undefined' &&
    (components.size > 0 || wrappers.length > 0)
  ) {
    const all = editor.doc.slice(span(0, editor.doc.size(root), root));
    return (
      <div {...props} style={{ ...STYLE, ...style }} suppressHydrationWarning>
        {renderStaticNodes(
          editor,
          components,
          wrappers,
          all.value.children,
          root ?? 'main'
        )}
      </div>
    );
  }
  return (
    <>
      {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- Contenteditable host receives drag and key events managed by mount(). */}
      <div
        {...props}
        aria-readonly={isReadOnly ? 'true' : undefined}
        ref={host}
        onDragLeave={(event) =>
          handleReactDrag('dragleave', onDragLeave, event)
        }
        onDragOver={(event) => handleReactDrag('dragover', onDragOver, event)}
        onDrop={(event) => handleReactDrag('drop', onDrop, event)}
        onKeyDown={
          onKeyDown
            ? (event) => {
                if (!event.defaultPrevented) onKeyDown(event);
              }
            : undefined
        }
        style={{ ...STYLE, ...style }}
        // oxlint-disable-next-line react/no-danger -- `toHTML` escapes the text and leaves out what could run code.
        dangerouslySetInnerHTML={html}
        suppressHydrationWarning
      />
      {open.map((slot) => {
        const { key, host: into } = slot.view;
        const component = components.get(slot.read()?.type ?? nameOf(key));
        if (typeof key === 'string') {
          const Component = component as
            | ComponentType<NodeViewProps>
            | undefined;
          return (
            <Portal
              key={slot.id}
              slot={slot}
              editor={editor}
              Component={Component}
              wrappers={wrappers}
            />
          );
        }
        const Widget = component as ComponentType<WidgetProps> | undefined;
        if (!Widget) return null;
        return createPortal(
          <Widget editor={editor} widget={key.widget} />,
          into,
          slot.id
        );
      })}
    </>
  );
}
/** The name of a component is the part of a widget's key before the colon. */
const nameOf = (key: NodeView['key']): string =>
  typeof key === 'string' ? '' : key.widget.replace(/:.*/s, '');

/** Shows the editor around it, or one of its named roots. */
export function PlateView({ onMount, ...props }: PlateViewProps) {
  const { editor, root } = useScope();
  const [mounted, setMounted] = useState<Mounted | null>(null);
  const outer = useContext(ViewContext);
  const { readOnly = !!outer?.readOnly } = props;
  const view = useMemo(() => ({ mounted, readOnly }), [mounted, readOnly]);
  const slots = usePlugins(editor).getFacet(slotFacet);
  return (
    <ViewContext value={view}>
      {(slots as ReadonlyArray<ComponentType<SlotProps>>).reduceRight(
        (inner, Slot) => (
          <Slot editor={editor} mounted={mounted}>
            {inner}
          </Slot>
        ),
        <Editable
          root={root}
          {...props}
          readOnly={readOnly}
          onMount={(next) => {
            setMounted(next);
            onMount?.(next);
          }}
        />
      )}
    </ViewContext>
  );
}
