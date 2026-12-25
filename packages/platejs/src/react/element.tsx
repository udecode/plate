import React, {
  type ComponentType,
  createElement,
  type CSSProperties,
  Fragment,
  type ReactElement,
  type ReactNode,
  type Ref,
  type RefObject,
  useCallback,
  useContext,
  useSyncExternalStore,
} from 'react';

import {
  type Descendant,
  editingRuleFacet,
  type ElementNode,
  facet,
  type NodeKey,
  nodeKey as plateNodeKey,
  nodesPath,
  type Path,
  pathCompare,
  pathEquals,
  pluginOptions,
  selectionGet,
  type TextNode,
} from '../core';
import {
  ElementContext,
  ElementProvider,
  PortalViewDispatcherContext,
} from './plate-view-shared';
import { useComposedRef } from './refs';
import type { Editor } from './types';

const DEFAULT_ELEMENT_PATH: Path =
  /*#__PURE__*/
  Object.freeze([]);

type TagName = keyof React.JSX.IntrinsicElements | (string & {});

/** Props passed to custom leaf renderers for styled text runs. */
export type RenderLeafProps = {
  attributes: {
    'data-editor-leaf': true;
    'data-editor-leaf-end'?: number;
    'data-editor-leaf-start'?: number;
    [key: string]: unknown;
  };
  children: ReactNode;
  leaf: Omit<TextNode, 'text'>;
  leafPosition?: { end: number; isFirst?: true; isLast?: true; start: number };
  path?: Path;
  text: Omit<TextNode, 'text'>;
};

/** Props passed to custom text node renderers. */
export type RenderTextProps = {
  attributes: {
    'data-editor-dom-sync'?: true;
    'data-editor-dom-sync-reason'?: string;
    'data-editor-node': 'text';
    'data-editor-node-key'?: string;
    ref?: Ref<HTMLSpanElement>;
  };
  children: ReactNode;
  text: TextNode;
};

/** Props passed to custom empty-editor placeholder renderers. */
export type RenderPlaceholderProps = {
  attributes: {
    'aria-hidden': true;
    contentEditable: false;
    'data-editor-placeholder': true;
    dir?: 'rtl';
    ref: React.RefCallback<HTMLElement>;
    style: CSSProperties;
  };
  children: ReactNode;
};

/** Props and slot handles passed to void element renderers. */
export type RenderVoidProps<TElement extends ElementNode = ElementNode> = {
  attributes?: Readonly<Record<string, unknown>>;
  children?: ReactNode;
  editor?: Editor;
  element: TElement;
  focused?: boolean;
  path?: Path;
  selected?: boolean;
  slots: { contentRoot: any };
};

type UnwrapReactNode<T, TBase, TFallback = TBase> = T extends {
  readonly __nodeType?: infer N;
}
  ? N extends TBase
    ? TBase extends N
      ? TFallback
      : N
    : any
  : T extends TBase
    ? TBase extends T
      ? TFallback
      : T
    : any;

export type UnwrapReactElementType<T> = UnwrapReactNode<
  T,
  ElementNode,
  ElementNode & { readonly children: readonly Descendant[] }
>;
type UnwrapReactTextType<T> = UnwrapReactNode<T, TextNode>;

type ExternalTextAdapterLike<TConfig = undefined> = Readonly<{
  mount: (context: {
    actions: any;
    host: HTMLElement;
    state: Readonly<{
      config: TConfig;
      decorations: readonly any[];
      readOnly: boolean;
      selection: any;
      text: string;
      version: number;
    }>;
  }) => any;
}>;

type ExternalTextSlotOptions<TConfig = undefined> = Readonly<{
  adapter: ExternalTextAdapterLike<TConfig>;
  ariaLabel: string;
  fallback?: (children: ReactNode) => ReactNode;
}> &
  (undefined extends TConfig
    ? Readonly<{ config?: TConfig }>
    : Readonly<{ config: TConfig }>);

/** Props accepted by EditorElement and custom element node components. */
export interface EditorElementProps<TElement = ElementNode, TPlugin = unknown> {
  readonly as?: TagName;
  readonly attributes: any;
  readonly children?: ReactNode;
  readonly className?: string;
  readonly editor: Editor;
  readonly element: UnwrapReactElementType<TElement>;
  readonly inline?: boolean;
  readonly nodeKey?: NodeKey;
  readonly path?: Path;
  readonly plugin?: TPlugin;
  readonly ref?: Ref<any>;
  readonly slots: {
    readonly children: any;
    readonly contentBoundary: any;
    readonly contentRoot: any;
    readonly externalText: <TConfig = undefined>(
      opts: ExternalTextSlotOptions<TConfig>
    ) => ReactNode;
  };
  readonly style?: CSSProperties;
}

export const NOOP_ELEMENT_SUBSCRIBE = () => () => {};
const RET_UNDEF = () => undefined;

const isPrefixOf = (prefix: Path, target: Path) =>
  prefix.length <= target.length && prefix.every((v, i) => target[i] === v);

function isPathSelectedInEditor(
  editor: Editor | undefined,
  element: unknown,
  nodeKey: NodeKey | null | undefined,
  fallbackPath: Path,
  root: string | undefined
): 'node' | 'text' | undefined {
  const sel = editor && element ? selectionGet(editor) : null;
  if (!sel) return undefined;
  const normRoot = root === 'main' ? undefined : root;
  const rawSelRoot = (sel as { readonly root?: string }).root;
  if ((rawSelRoot === 'main' ? undefined : rawSelRoot) !== normRoot) {
    return undefined;
  }
  const livePath =
    nodeKey != null &&
    editor &&
    plateNodeKey(editor, fallbackPath, normRoot) !== nodeKey
      ? nodesPath(editor, nodeKey, normRoot)
      : fallbackPath;
  if (!livePath?.length) return undefined;
  if (sel.kind === 'node') {
    return sel.paths.some((p) => pathEquals(p, livePath)) ? 'node' : undefined;
  }
  if (sel.kind === 'text') {
    const [start, end] =
      pathCompare(sel.anchor.path, sel.focus.path) <= 0
        ? [sel.anchor.path, sel.focus.path]
        : [sel.focus.path, sel.anchor.path];
    if (
      isPrefixOf(livePath, start) ||
      isPrefixOf(livePath, end) ||
      (pathCompare(start, livePath) <= 0 && pathCompare(livePath, end) <= 0)
    ) {
      return 'text';
    }
  }
  return undefined;
}

/** Base wrapper component rendering a Plate document element with required DOM attributes. */
export function EditorElement<_TElement = ElementNode, TPlugin = unknown>({
  as,
  attributes,
  children,
  className,
  editor,
  element,
  inline,
  node: _node,
  nodeKey: _nodeKey,
  nodeProps: _nodeProps,
  path,
  plugin,
  ref,
  slots: _slots,
  style,
  ...rest
}: Partial<EditorElementProps<_TElement, TPlugin>> &
  Omit<React.HTMLAttributes<HTMLElement>, 'children' | 'style'> & {
    readonly as?: TagName;
    readonly node?: any;
    readonly nodeKey?: any;
    readonly nodeProps?: any;
    readonly ref?: Ref<any>;
  }): ReactElement {
  const parentCtx = useContext(ElementContext);
  const resolvedPath = path ?? parentCtx?.path ?? DEFAULT_ELEMENT_PATH;
  const nodeKey =
    element && editor
      ? plateNodeKey(editor, element, parentCtx?.root)
      : (_nodeKey ?? null);
  const dispatcher = useContext(PortalViewDispatcherContext);
  const subscribeSel = useCallback(
    (fn: () => void) =>
      dispatcher && nodeKey != null
        ? dispatcher.subscribeSelectionForKey(nodeKey, fn)
        : editor && element
          ? editor.subscribe(fn)
          : NOOP_ELEMENT_SUBSCRIBE(),
    [dispatcher, editor, element, nodeKey]
  );
  const selMode = useSyncExternalStore(
    subscribeSel,
    () =>
      isPathSelectedInEditor(
        editor,
        element,
        nodeKey,
        resolvedPath,
        parentCtx?.root
      ),
    RET_UNDEF
  );
  const elType =
    typeof (element as { type?: unknown } | undefined)?.type === 'string'
      ? (element as { type: string }).type
      : undefined;
  const isVoid = Boolean(elType && editor?.state?.schema?.isVoid?.(elType));
  const mergedClassName = [
    elType && `editor-${elType.replace(/_/g, '-')}`,
    typeof attributes?.className === 'string' && attributes.className,
    className,
  ]
    .filter(Boolean)
    .join(' ');
  const attrStyle =
    attributes?.style && typeof attributes.style === 'object'
      ? (attributes.style as CSSProperties)
      : undefined;
  const mergedRef = useComposedRef(ref, attributes?.ref);
  const isInline =
    inline ??
    Boolean(
      attributes?.['data-editor-inline'] ||
      (elType && editor?.state?.schema?.isInline?.(elType))
    );
  // Noneditable spaces give the browser a caret boundary on each side.
  type AffinityBag = {
    options?: { rules?: { selection?: { affinity?: string } } };
    rules?: { selection?: { affinity?: string } };
  };
  const pluginRec = plugin as AffinityBag | undefined;
  const optAffinity =
    editor && elType
      ? (facet(editor, editingRuleFacet).find(
          (r) =>
            (r.type === elType || r.pluginKey === elType) &&
            r.selection?.affinity
        )?.selection?.affinity ??
        pluginOptions<AffinityBag>(editor, elType)?.rules?.selection?.affinity)
      : undefined;
  const inset =
    (pluginRec?.rules?.selection?.affinity ??
      pluginRec?.options?.rules?.selection?.affinity ??
      optAffinity) === 'directional'
      ? createElement(
          'span',
          { contentEditable: false, style: { fontSize: 0, lineHeight: 0 } },
          '\u00A0'
        )
      : null;
  const rendered = React.createElement(
    as ?? (isInline ? 'span' : 'div'),
    {
      ...attributes,
      ...(selMode !== undefined && {
        'data-editor-selected': 'true',
        'data-editor-selection-mode': selMode,
      }),
      ...(isVoid && selMode === 'text' && { 'data-selected': 'true' }),
      ...rest,
      'data-editor-node': 'element',
      'data-node-type': attributes?.['data-node-type'] ?? element?.type,
      ...(nodeKey != null &&
        attributes?.['data-editor-node-key'] === undefined && {
          'data-editor-node-key': String(nodeKey),
        }),
      ...(mergedClassName && { className: mergedClassName }),
      ...((ref || attributes?.ref) && { ref: mergedRef }),
      style: {
        ...(!isInline && { position: 'relative' }),
        ...attrStyle,
        ...style,
      },
    },
    inset && children != null
      ? createElement(Fragment, null, children, inset)
      : children
  );
  return element
    ? createElement(
        ElementProvider,
        {
          value: {
            element,
            nodeKey,
            path: resolvedPath,
            ...(parentCtx?.root !== undefined && { root: parentCtx.root }),
          },
        },
        inset
          ? createElement(
              Fragment,
              null,
              inset,
              rendered,
              children == null ? inset : null
            )
          : rendered
      )
    : rendered;
}

/** Props accepted by EditorLeaf and custom mark leaf components. */
export interface EditorLeafProps<TText = TextNode, TPlugin = unknown> {
  readonly as?: TagName;
  readonly attributes: Readonly<Record<string, unknown>>;
  readonly children?: ReactNode;
  readonly className?: string;
  readonly editor: Editor;
  readonly leaf: UnwrapReactTextType<TText>;
  readonly plugin?: TPlugin;
  readonly style?: CSSProperties;
  readonly text: UnwrapReactTextType<TText>;
  readonly [key: string]: unknown;
}

/** Base wrapper component rendering a styled text leaf span with editor attributes. */
export const EditorLeaf = <TText = TextNode, TPlugin = unknown>({
  as = 'span',
  attributes,
  children,
  className,
  style,
}: EditorLeafProps<TText, TPlugin>): ReactElement =>
  createElement(as, { ...attributes, className, style }, children);

/** Props accepted by EditorText node components. */
export interface EditorTextProps<TText = TextNode> {
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly children?: ReactNode;
  readonly className?: string;
  readonly text?: TText;
  readonly [key: string]: unknown;
}

/** Base wrapper component rendering a text node span with editor attributes. */
export const EditorText = ({
  attributes,
  children,
  className,
}: EditorTextProps): ReactElement =>
  createElement('span', { ...attributes, className }, children);

/** Fallback renderer called when an element type has no registered component. */
export type RenderUnknownElementRenderer = (props: any) => ReactNode;

/** Props passed to a plugin node wrapper component around a rendered element. */
export interface RenderNodeWrapperProps<TElement = ElementNode> {
  readonly attributes: Readonly<Record<string, unknown>>;
  readonly children: ReactNode;
  readonly className?: string;
  readonly editor: Editor;
  readonly element: UnwrapReactElementType<TElement>;
  readonly path?: Path;
  readonly renderPath: Path;
  readonly slots: any;
  readonly [key: string]: unknown;
}

/** Component or factory function wrapping rendered document elements. */
export type RenderNodeWrapper<TElement = any> =
  | ComponentType<RenderNodeWrapperProps<TElement>>
  | (((
      props: RenderNodeWrapperProps<TElement>
    ) =>
      | ((innerProps: RenderNodeWrapperProps<TElement>) => ReactNode)
      | ReactNode
      | undefined) & {
      domSpec?: (ctx: {
        readonly editor: Editor;
        readonly element: UnwrapReactElementType<TElement>;
        readonly [key: string]: unknown;
      }) => any;
    });

/** Descriptor pairing a RenderNodeWrapper with an optional key and match predicate. */
export interface RenderNodeWrapperDescriptor<TElement = any> {
  readonly component: RenderNodeWrapper<TElement>;
  readonly key?: string;
  readonly match?: (ctx: {
    readonly editor: Editor;
    readonly element: UnwrapReactElementType<TElement>;
    readonly node: UnwrapReactElementType<TElement>;
    readonly path: Path;
    readonly renderPath: Path;
    readonly [key: string]: unknown;
  }) => boolean;
}

/** Props passed to beforeEditable and afterEditable slot components. */
export interface EditableSiblingProps {
  readonly editableRef: RefObject<HTMLDivElement | null>;
  readonly editor?: Editor;
}

/** Props passed to wrapContent slot components surrounding editable content. */
export interface WrapContentProps {
  readonly [dataAttr: `data-${string}`]: unknown;
  readonly children: ReactNode;
}

/** Props passed to wrapRoot slot components surrounding the editor root. */
export interface WrapRootProps {
  readonly children: ReactNode;
  readonly editableRef: RefObject<HTMLDivElement | null>;
}
