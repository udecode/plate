import React, {
  type ReactNode,
  type Ref,
  type CSSProperties,
  type ReactElement,
  useContext,
  useCallback,
  useSyncExternalStore,
  createElement,
  type ComponentType,
  type RefObject,
} from 'react';

import {
  type TextNode,
  type Path,
  type ElementNode,
  type Descendant,
  type NodeKey,
  pathEquals,
  pathCompare,
} from '../../core';
import { ElementContext } from '../../react';
import {
  PortalViewDispatcherContext,
  ElementProvider,
} from '../../react/plate-view-shared';
import type { ExternalTextOptions } from '../code-block/react/external-text';
import { DEFAULT_ELEMENT_PATH } from '../nodes/react/hooks';
import { useComposedRef } from './refs';
import type { Editor } from './types';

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
  leafPosition?: {
    end: number;
    isFirst?: true;
    isLast?: true;
    start: number;
  };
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
  slots: {
    contentRoot: any;
  };
};

export type UnwrapReactElementType<T> = T extends {
  readonly __nodeType?: infer N;
}
  ? N extends ElementNode
    ? ElementNode extends N
      ? ElementNode & { readonly children: readonly Descendant[] }
      : N
    : any
  : T extends ElementNode
    ? ElementNode extends T
      ? ElementNode & { readonly children: readonly Descendant[] }
      : T
    : any;

type UnwrapReactTextType<T> = T extends { readonly __nodeType?: infer N }
  ? N extends TextNode
    ? TextNode extends N
      ? TextNode
      : N
    : any
  : T extends TextNode
    ? TextNode extends T
      ? TextNode
      : T
    : any;

/** Props accepted by EditorElement and custom element node components. */
export interface EditorElementProps<TElement = ElementNode, TPlugin = unknown> {
  readonly as?: keyof React.JSX.IntrinsicElements | (string & {});
  readonly attributes: any;
  readonly children?: ReactNode;
  readonly className?: string;
  readonly editor: Editor;
  readonly element: UnwrapReactElementType<TElement>;
  readonly inline?: boolean;
  readonly path?: Path;
  readonly plugin?: TPlugin;
  readonly ref?: Ref<any>;
  readonly slots: {
    readonly children: any;
    readonly contentBoundary: any;
    readonly contentRoot: any;
    readonly externalText: <TConfig = undefined>(
      opts: ExternalTextOptions<TConfig>
    ) => ReactNode;
  };
  readonly style?: CSSProperties;
}

export const NOOP_ELEMENT_SUBSCRIBE = () => () => {};

function isPathSelectedInEditor(
  editor: Editor | undefined,
  element: unknown,
  nodeKey: NodeKey | null | undefined,
  fallbackPath: Path,
  root: string | undefined
): 'node' | 'text' | undefined {
  if (!editor || !element) return undefined;
  const sel = editor.read?.selection?.();
  if (!sel) return undefined;
  const normRoot = root === 'main' ? undefined : root;
  const rawSelRoot = (sel as { readonly root?: string }).root;
  const normSelRoot = rawSelRoot === 'main' ? undefined : rawSelRoot;
  if (normSelRoot !== normRoot) return undefined;
  const livePath =
    nodeKey != null && editor.read.key(fallbackPath, normRoot) !== nodeKey
      ? editor.read.nodes.path(nodeKey, normRoot)
      : fallbackPath;
  if (!livePath || livePath.length === 0) return undefined;
  if (sel.kind === 'node') {
    return sel.paths.some((p) => pathEquals(p, livePath)) ? 'node' : undefined;
  }
  if (sel.kind === 'text') {
    const cmp = pathCompare(sel.anchor.path, sel.focus.path);
    const start = cmp <= 0 ? sel.anchor.path : sel.focus.path;
    const end = cmp <= 0 ? sel.focus.path : sel.anchor.path;
    const isPrefixOf = (prefix: Path, target: Path) =>
      prefix.length <= target.length &&
      prefix.every((v, idx) => target[idx] === v);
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
    readonly as?: keyof React.JSX.IntrinsicElements | (string & {});
    readonly node?: any;
    readonly nodeKey?: any;
    readonly nodeProps?: any;
    readonly ref?: Ref<any>;
  }): ReactElement {
  const parentElementCtx = useContext(ElementContext);
  const resolvedPath = path ?? parentElementCtx?.path ?? DEFAULT_ELEMENT_PATH;
  const nodeKey =
    element && editor && typeof editor.read?.key === 'function'
      ? editor.read.key(element, parentElementCtx?.root)
      : (_nodeKey ?? null);
  const dispatcher = useContext(PortalViewDispatcherContext);
  const subscribeSel = useCallback(
    (onChange: () => void) =>
      dispatcher && nodeKey != null
        ? dispatcher.subscribeSelectionForKey(nodeKey, onChange)
        : editor && element
          ? editor.subscribe(onChange)
          : NOOP_ELEMENT_SUBSCRIBE(),
    [dispatcher, editor, element, nodeKey]
  );
  const selectionMode = useSyncExternalStore(
    subscribeSel,
    () =>
      isPathSelectedInEditor(
        editor,
        element,
        nodeKey,
        resolvedPath,
        parentElementCtx?.root
      ),
    () => undefined
  );
  const isVoidElement = Boolean(
    editor &&
    element &&
    typeof (element as { readonly type?: unknown }).type === 'string' &&
    editor.kit?.schema?.isVoid?.((element as { readonly type: string }).type)
  );
  const typeClass =
    element && typeof (element as { readonly type?: unknown }).type === 'string'
      ? `editor-${(element as { readonly type: string }).type.replace(/_/g, '-')}`
      : undefined;
  const attrClassName =
    typeof attributes?.className === 'string'
      ? attributes.className
      : undefined;
  const mergedClassName = [typeClass, attrClassName, className]
    .filter((c): c is string => typeof c === 'string' && c.length > 0)
    .join(' ');
  const attrStyle =
    attributes?.style && typeof attributes.style === 'object'
      ? (attributes.style as CSSProperties)
      : undefined;
  const mergedRef = useComposedRef(ref, attributes?.ref);
  const isInlineElement =
    inline ??
    Boolean(
      attributes?.['data-editor-inline'] ||
      (editor &&
        element &&
        typeof (element as { readonly type?: unknown }).type === 'string' &&
        editor.kit?.schema?.isInline?.(
          (element as { readonly type: string }).type
        ))
    );
  const resolvedAs = as ?? (isInlineElement ? 'span' : 'div');
  const rules = (
    plugin as { rules?: { selection?: { affinity?: string } } } | undefined
  )?.rules;
  // Noneditable spaces give the browser a caret boundary on each side.
  const inset =
    rules?.selection?.affinity === 'directional'
      ? createElement(
          'span',
          { contentEditable: false, style: { fontSize: 0, lineHeight: 0 } },
          '\u00A0'
        )
      : null;
  const rendered = React.createElement(
    resolvedAs,
    {
      ...attributes,
      ...(selectionMode !== undefined
        ? {
            'data-editor-selected': 'true',
            'data-editor-selection-mode': selectionMode,
          }
        : {}),
      ...(isVoidElement && selectionMode === 'text'
        ? { 'data-selected': 'true' }
        : {}),
      ...rest,
      'data-editor-node': 'element',
      'data-node-type': attributes?.['data-node-type'] ?? element?.type,
      ...(nodeKey !== null &&
      nodeKey !== undefined &&
      attributes?.['data-editor-node-key'] === undefined
        ? { 'data-editor-node-key': String(nodeKey) }
        : {}),
      ...(mergedClassName ? { className: mergedClassName } : {}),
      ...(ref || attributes?.ref ? { ref: mergedRef } : {}),
      style: {
        ...(!isInlineElement && { position: 'relative' }),
        ...attrStyle,
        ...style,
      },
    },
    inset && children != null
      ? createElement(React.Fragment, null, children, inset)
      : children
  );
  if (!element) return rendered;
  return createElement(
    ElementProvider,
    {
      value: {
        element,
        nodeKey,
        path: resolvedPath,
        ...(parentElementCtx?.root !== undefined
          ? { root: parentElementCtx.root }
          : {}),
      },
    },
    inset
      ? createElement(
          React.Fragment,
          null,
          inset,
          rendered,
          children == null ? inset : null
        )
      : rendered
  );
}

/** Props accepted by EditorLeaf and custom mark leaf components. */
export interface EditorLeafProps<TText = TextNode, TPlugin = unknown> {
  readonly as?: keyof React.JSX.IntrinsicElements | (string & {});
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
export function EditorLeaf<TText = TextNode, TPlugin = unknown>({
  as = 'span',
  attributes,
  children,
  className,
  style,
}: EditorLeafProps<TText, TPlugin>): ReactElement {
  return createElement(as, { ...attributes, className, style }, children);
}

/** Props accepted by EditorText node components. */
export interface EditorTextProps<TText = TextNode> {
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly children?: ReactNode;
  readonly className?: string;
  readonly text?: TText;
  readonly [key: string]: unknown;
}

/** Base wrapper component rendering a text node span with editor attributes. */
export function EditorText({
  attributes,
  children,
  className,
}: EditorTextProps): ReactElement {
  return createElement('span', { ...attributes, className }, children);
}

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
