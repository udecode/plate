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

import { drawnOf, markupOf } from '#react-markup-source';

import { drawNode } from '../core/draw';
import type { Editor } from '../core/editor';
import {
  componentFacet,
  type NodeWrapperEntry,
  nodeWrapperFacet,
  slotFacet,
} from '../core/facets';
import { dispatchMountedDomEvent } from '../core/mounted';
import {
  type DOMSpec,
  type ElementNode,
  isElementNode,
  type NodeJSON,
  type NodeKey,
} from '../core/types';
import { listen, stopAll } from '../dom/layout';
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
import { wrapped, wrappersOf } from './wrappers';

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
    () => ({ key: nodeKey, content }),
    [nodeKey, content]
  );
  const inner = content && contentOf(content);
  const body = Component ? (
    <Component editor={editor} element={element} nodeKey={nodeKey}>
      {inner}
    </Component>
  ) : (
    inner
  );
  return createPortal(
    <NodeContext value={scope}>
      {wrapped(wrappers, editor, element, nodeKey, body)}
    </NodeContext>,
    host
  );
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
const DRAGS = ['dragover', 'drop', 'dragleave'] as const;
const DELEGATED_DRAG_EVENTS: ReadonlySet<string> =
  /*#__PURE__*/
  new Set(DRAGS);
const SEEN_DRAGS = new WeakSet<Event>();

/**
 * A drag the way React tells of one. React does not see that what a component draws is in the host, so the host hears of
 * all drags itself.
 */
function toReact(event: Event, currentTarget: HTMLElement) {
  let isStopped = false;
  const own: Record<PropertyKey, unknown> = {
    currentTarget,
    isDefaultPrevented: () => event.defaultPrevented,
    isPropagationStopped: () => isStopped,
    nativeEvent: event,
    persist() {},
    stopPropagation() {
      isStopped = true;
      event.stopPropagation();
    },
  };
  return new Proxy(event, {
    get(_, name) {
      const value = own[name] ?? Reflect.get(event, name);
      return typeof value === 'function' ? value.bind(event) : value;
    },
  }) as unknown as ReactDragEvent<HTMLDivElement>;
}

/** The host of a view, with the components that draw into it. */
function Editable({
  root,
  rootKind,
  readOnly,
  placeholder,
  reviewAccessibilityMode,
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
  const [slots] = useState(createSlots);
  const runDrag = (
    event: Event,
    reactEvent?: ReactDragEvent<HTMLDivElement>
  ) => {
    const { current } = mounted;
    if (!current || SEEN_DRAGS.has(event)) return;
    SEEN_DRAGS.add(event);
    const name = event.type as (typeof DRAGS)[number];
    const synthetic = reactEvent ?? toReact(event, current.host);
    (name === 'drop'
      ? onDrop
      : name === 'dragover'
        ? onDragOver
        : onDragLeave)?.(synthetic);
    if (!synthetic.isDefaultPrevented() && !event.defaultPrevented) {
      dispatchMountedDomEvent(current, name, event);
    }
  };
  const onDrag = (event: ReactDragEvent<HTMLDivElement>) =>
    runDrag(event.nativeEvent, event);
  const hearDrag = useEffectEvent((event: Event) => {
    const { target } = event;
    if (
      target instanceof Node &&
      slots.read().some(({ view }) => view.host.contains(target))
    ) {
      runDrag(event);
    }
  });
  const compiledPlugins = usePlugins(editor);
  const editorReadOnly = useSyncExternalStore(
    editor.onConfigure,
    () => editor.readOnly,
    () => editor.readOnly
  );
  const isReadOnly = Boolean(readOnly || editorReadOnly);
  const components = compiledPlugins.getFacet(componentFacet);
  const wrappers = compiledPlugins.getFacet(nodeWrapperFacet);
  // React leaves the content alone as long as it gets the same object.
  const [html] = useState(() => ({ __html: markupOf(editor, root) }));
  const options = useMemo<MountOptions>(() => {
    const isDrawn = (node: NodeJSON | null | undefined, key: NodeKey) =>
      components.has(`${node?.type}`) ||
      wrappersOf(wrappers, editor, node, key).length > 0;
    return {
      root,
      rootKind,
      readOnly,
      placeholder,
      scope,
      delegateEvents: DELEGATED_DRAG_EVENTS,
      // Only a wrapper that names no types can want any element.
      drawn: wrappers.every(({ targets }) => targets)
        ? new Set([
            ...components.keys(),
            ...wrappers.flatMap(({ targets = [] }) => targets),
          ])
        : undefined,
      spec(node, key): DOMSpec | null {
        if (!isElementNode(node) || !isDrawn(node, key)) return null;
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
        if (typeof key !== 'string') {
          return components.has(nameOf(key)) ? slots.open(view, null) : null;
        }
        const node = editor.doc.node(key)?.value;
        return node && isDrawn(node, key) ? slots.open(view, node) : null;
      },
    };
  }, [
    editor,
    scope,
    slots,
    components,
    wrappers,
    root,
    rootKind,
    readOnly,
    placeholder,
  ]);
  useLayoutEffect(() => mounted.current?.update(options), [options]);
  const start = useEffectEvent((element: HTMLDivElement) => {
    const now = mountEditor(element, editor, {
      ...options,
      reviewAccessibilityMode,
      virtual,
    });
    mounted.current = now;
    slots.publish();
    now.view.subscribe(slots.publish);
    onMount?.(now);
    if (autoFocus) now.view.focus();
    return [
      () => {
        mounted.current = null;
      },
      () => now.destroy(),
      slots.publish,
      ...DRAGS.map((name) => listen(element, name, hearDrag)),
    ];
  });
  const end = useEffectEvent(() => onMount?.(null));
  const isVirtual = !!virtual;
  useLayoutEffect(() => {
    const stops = host.current ? start(host.current) : [];
    return () => {
      stopAll(stops);
      end();
    };
  }, [editor, scope, root, rootKind, isVirtual, reviewAccessibilityMode]);
  const open = useSyncExternalStore(slots.subscribe, slots.read, slots.read);
  const own = {
    ...props,
    style: { ...STYLE, ...style },
    suppressHydrationWarning: true,
    // A browser lets Tab into text that can be edited only, and a reader has shortcuts too.
    tabIndex: props.tabIndex ?? (isReadOnly ? 0 : undefined),
  };
  const drawn = drawnOf(editor, root, own);
  if (drawn) return drawn;
  return (
    <>
      {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- Contenteditable host receives drag and key events managed by mount(). */}
      <div
        {...own}
        aria-readonly={isReadOnly ? 'true' : undefined}
        ref={host}
        onDragLeave={onDrag}
        onDragOver={onDrag}
        onDrop={onDrag}
        onKeyDown={
          onKeyDown
            ? (event) => {
                if (!event.defaultPrevented) onKeyDown(event);
              }
            : undefined
        }
        // oxlint-disable-next-line react/no-danger -- `toHTML` escapes the text and leaves out what could run code.
        dangerouslySetInnerHTML={html}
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
