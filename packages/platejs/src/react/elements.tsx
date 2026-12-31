/** @jsxRuntime automatic */
import {
  type ComponentType,
  createElement,
  type ElementType,
  type HTMLAttributes,
  type ReactNode,
  type Ref,
  useContext,
  useLayoutEffect,
  useRef,
} from 'react';

import type { Editor } from '../core/editor';
import { type FacetNode, provide } from '../core/facet';
import {
  componentFacet,
  type ReactRenderEntry,
  reactRenderFacet,
  slotFacet,
} from '../core/facets';
import { type ElementNode, isElementNode, type NodeJSON } from '../core/types';
import type { ContentSlice } from '../kernel/view/types';
import { NodeContext, usePlugins, ViewContext } from './context';
import type { NodeViewProps, SlotProps, WidgetProps } from './plate-view';
import { useEditorSelector } from './selectors';

/** What a component gets that draws an element, together with what `EditorElement` takes. */
export interface EditorElementProps<E extends NodeJSON = ElementNode>
  extends NodeViewProps<E>, Omit<HTMLAttributes<HTMLElement>, 'children'> {
  /** The tag to draw. It is a `span` for an inline element and a `div` for others when omitted. */
  readonly as?: ElementType;
  readonly ref?: Ref<HTMLElement>;
}
type Attributes = Readonly<Record<string, unknown>>;

/** Runs the hook of one plugin, which needs a component of its own since plugins come and go. */
function Extend({
  entry,
  editor,
  node,
  attributes,
  children,
}: {
  entry: ReactRenderEntry;
  editor: Editor;
  node: ElementNode;
  attributes: Attributes;
  children: (attributes: Attributes) => ReactNode;
}) {
  const more = entry.useAttributes({ editor, node });
  return children(more ? join(attributes, more) : attributes);
}
/** The second one wins, except that classes and styles add up. */
function join(first: Attributes, second: Attributes): Attributes {
  const className = [first.className, second.className]
    .filter(Boolean)
    .join(' ');
  const style = { ...(first.style as object), ...(second.style as object) };
  return {
    ...first,
    ...second,
    ...(className && { className }),
    ...(Object.keys(style).length > 0 && { style }),
  };
}
/** The outermost element of a component that draws an element. It takes on what plugins add to it. */
export function EditorElement<E extends NodeJSON = ElementNode>({
  as,
  editor,
  element,
  nodeKey: _,
  children,
  ...props
}: EditorElementProps<E>): ReactNode {
  const { type } = element;
  const node: NodeJSON = element;
  const isInline =
    editor.state.schema.nodes[typeof type === 'string' ? type : '']?.inline;
  const draw = (attributes: Attributes) =>
    createElement(
      as ?? (isInline ? 'span' : 'div'),
      { 'data-node-type': type, ...join(attributes, props) },
      children
    );
  const plugins = usePlugins(editor);
  if (!isElementNode(node)) return draw({});
  return plugins
    .getFacet(reactRenderFacet)
    .filter((entry) => entry.type === type)
    .reduceRight<(attributes: Attributes) => ReactNode>(
      (next, entry) => (attributes) => (
        <Extend
          entry={entry}
          editor={editor}
          node={node}
          attributes={attributes}
        >
          {next}
        </Extend>
      ),
      draw
    )({});
}

/** Draws the elements of a type with a component. A type can be the key of the plugin that owns it. */
export const nodeView = <E extends NodeJSON = ElementNode>({
  type,
  component,
}: Readonly<{
  type: string;
  component: ComponentType<EditorElementProps<E>>;
}>): FacetNode => provide(componentFacet, { type, component });
/** Draws widgets with a component. The name of a widget is what its key has before the colon. */
export const widgetView = ({
  name,
  component,
}: Readonly<{
  name: string;
  component: ComponentType<WidgetProps>;
}>): FacetNode => provide(componentFacet, { type: name, component });

const PLACES = {
  /** Around the view and what is beside it. The component has to put its `children` somewhere. */
  wrapRoot: (component: ComponentType<SlotProps>) =>
    provide(slotFacet, component, { precedence: 'high' }),
  beforeEditable: (Component: ComponentType<SlotProps>) =>
    provide(slotFacet, ({ children, ...props }: SlotProps) => (
      <>
        <Component {...props} />
        {children}
      </>
    )),
  afterEditable: (Component: ComponentType<SlotProps>) =>
    provide(slotFacet, ({ children, ...props }: SlotProps) => (
      <>
        {children}
        <Component {...props} />
      </>
    )),
};
type Place = keyof typeof PLACES;
type GatedPlace = Exclude<Place, 'wrapRoot'>;
type SlotOptions =
  | Readonly<{
      name: 'wrapRoot';
      component: ComponentType<SlotProps>;
      when?: undefined;
    }>
  | Readonly<{
      name: GatedPlace;
      component: ComponentType<SlotProps>;
      when?: (editor: Editor) => boolean;
    }>;

/** Mounts a component around, before or after a view while its condition holds. */
export function slotView(options: SlotOptions): FacetNode;
export function slotView(
  place: Place,
  component: ComponentType<SlotProps>
): FacetNode;
export function slotView(
  place: GatedPlace,
  component: ComponentType<SlotProps>,
  when: (editor: Editor) => boolean
): FacetNode;
export function slotView(
  ...args:
    | [SlotOptions]
    | [Place, ComponentType<SlotProps>, ((editor: Editor) => boolean)?]
): FacetNode {
  const {
    name,
    component: Component,
    when,
  } = args.length === 1
    ? args[0]
    : { name: args[0], component: args[1], when: args[2] };
  if (name === 'wrapRoot' && when) {
    throw new Error(
      'slotView({ name: "wrapRoot" }) does not support `when` because toggling a wrapper remounts the editor.'
    );
  }
  return PLACES[name](
    when
      ? (props) =>
          useEditorSelector(when, { editor: props.editor }) ? (
            <Component {...props} />
          ) : null
      : Component
  );
}

/**
 * Draws some of the children of an element where it stands, so that a component can split them, as a summary and what it
 * opens. Use several of them in place of `children`. They count like `Array.slice`.
 */
export function SlotSlice({
  from = 0,
  to = Infinity,
}: Readonly<{ from?: number; to?: number }>): ReactNode {
  const node = useContext(NodeContext);
  const view = useContext(ViewContext)?.mounted?.view;
  const host = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const { content, slices } = node ?? {};
    if (!host.current || !content || !slices || !view) return undefined;
    const slice: ContentSlice = { host: host.current, from, to };
    slices.add(slice);
    view.slice(content, [...slices]);
    return () => {
      slices.delete(slice);
      view.slice(content, [...slices]);
    };
  }, [node, view, from, to]);
  return <span ref={host} style={{ display: 'contents' }} />;
}
