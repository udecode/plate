import React, {
  type HTMLAttributes,
  type ReactElement,
  useCallback,
  useSyncExternalStore,
} from 'react';

import {
  type ElementNode,
  getPlainText,
  isElementNode,
  type NodeKey,
  type Path,
} from '../../../core';
import {
  BaseFootnoteDefinitionPlugin,
  BaseFootnotePlugin,
  formatFootnoteOrdinal,
  type FootnotePluginState,
} from '../../../features/footnote';
import type {
  LayoutIntrospector,
  PageLayoutPage,
  PagePlacedFootnote,
  PageRect,
  PageSectionSettings,
  PageSettings,
} from '../../../pagination';
import {
  type Editor,
  type ReactPluginConfigOptions,
  type ReactPluginHandle,
  toReactPlugin,
  useEditor,
  useOptionalEditor,
} from '../../react';

function escapeCssAttrValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replace(/["\\\n\r\f]/gu, '\\$&');
}

function resolveFirstTextPath(editor: Editor, basePath: Path): Path {
  const node = editor.read.node(basePath);
  if (!isElementNode(node)) return basePath;
  let cur: ElementNode = node;
  const path = [...basePath];
  while (cur.children.length > 0) {
    const first = cur.children[0];
    path.push(0);
    if (!isElementNode(first)) return path;
    cur = first;
  }
  return path;
}

type FootnoteReactApi = {
  readonly focusDefinition: (input: { readonly ref: string }) => boolean;
  readonly focusReference: (input: {
    readonly index?: number;
    readonly ref: string;
  }) => boolean;
};

const ReactFootnoteBase = BaseFootnotePlugin.extend<
  Record<never, never>,
  Record<never, never>,
  FootnoteReactApi,
  FootnotePluginState
>({
  api: ({ editor }): FootnoteReactApi => ({
    focusDefinition: ({ ref }: { readonly ref: string }): boolean => {
      if (!ref) return false;
      const defEntry = editor
        .plugin(BaseFootnotePlugin)
        .api.definition({ ref });
      if (!defEntry) return false;
      const [, defPath] = defEntry;
      const textPath = resolveFirstTextPath(editor, defPath);
      editor.tx(
        (tx) => {
          tx.setSelection({
            anchor: { offset: 0, path: textPath },
            focus: { offset: 0, path: textPath },
            kind: 'text',
          });
        },
        { origin: 'footnote:focus-definition', save: false }
      );
      const domNode =
        resolveFootnoteTargetDOMNode(editor, ref) ??
        (editor.api?.dom?.resolveDOMNode?.(defPath) as HTMLElement | null);
      if (domNode && typeof domNode.focus === 'function') {
        domNode.focus({ preventScroll: false });
      }
      editor.api?.dom?.focus?.();
      return true;
    },
    focusReference: ({
      index = 0,
      ref,
    }: {
      readonly index?: number;
      readonly ref: string;
    }): boolean => {
      if (!ref) return false;
      const refs = editor.plugin(BaseFootnotePlugin).api.references({ ref });
      const target = refs[index] ?? refs[0];
      if (!target) return false;
      const [, refPath] = target;
      editor.tx(
        (tx) => {
          tx.setSelection({ kind: 'node', paths: [refPath] });
        },
        { origin: 'footnote:focus-reference', save: false }
      );
      if (typeof document !== 'undefined') {
        const escaped = escapeCssAttrValue(ref);
        const matches = document.querySelectorAll<HTMLElement>(
          `[data-footnote-ref="${escaped}"], [data-footnote-id="${escaped}"]`
        );
        const targetDom =
          matches[index] ??
          matches[0] ??
          (editor.api?.dom?.resolveDOMNode?.(refPath) as HTMLElement | null);
        if (targetDom) {
          const btn =
            targetDom.tagName === 'BUTTON'
              ? targetDom
              : targetDom.querySelector<HTMLElement>('button');
          (btn ?? targetDom).focus?.({ preventScroll: false });
        }
      }
      return true;
    },
  }),
});

export interface FootnoteReactPluginConfigOptions extends ReactPluginConfigOptions {
  readonly initialState?: Partial<FootnotePluginState>;
}

export type FootnoteReactPluginHandle = Omit<
  ReactPluginHandle<typeof ReactFootnoteBase>,
  'configure'
> & {
  readonly __nodeType?: (typeof ReactFootnoteBase)['__nodeType'];
  readonly base: typeof ReactFootnoteBase;
  readonly configure: (
    config: FootnoteReactPluginConfigOptions
  ) => ReturnType<ReactPluginHandle<typeof ReactFootnoteBase>['configure']>;
  readonly defaultOptions: (typeof ReactFootnoteBase)['defaultOptions'];
  readonly extend: ReactPluginHandle<typeof ReactFootnoteBase>['extend'];
  readonly key: (typeof ReactFootnoteBase)['key'];
  readonly name: (typeof ReactFootnoteBase)['key'];
  readonly of: (typeof ReactFootnoteBase)['of'];
  readonly spec: (typeof ReactFootnoteBase)['spec'];
};

export const FootnotePlugin: FootnoteReactPluginHandle =
  toReactPlugin(ReactFootnoteBase);
export const FootnoteDefinitionPlugin = toReactPlugin(
  BaseFootnoteDefinitionPlugin
);

export interface PagedFootnotesBandProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  'children'
> {
  readonly children?: React.ReactNode;
  readonly className?: string;
  readonly dividerClassName?: string;
  readonly editorClassName?: string;
  readonly footnotes?: readonly PagePlacedFootnote[];
  readonly introspector?: LayoutIntrospector;
  readonly page?: PageLayoutPage;
  readonly pageCount?: number;
  readonly pageIndex?: number;
  readonly rect?: PageRect;
  readonly section?: PageSectionSettings;
  readonly sectionIndex?: number;
  readonly sectionPageIndex?: number;
  readonly settings?: PageSettings;
}

function PagedFootnoteItem({
  fallbackIndex,
  refId,
}: {
  readonly fallbackIndex: number;
  readonly refId: string;
}): ReactElement {
  const editor = useOptionalEditor();
  let label = String(fallbackIndex + 1);
  let bodyText = '';
  if (editor) {
    try {
      const fnApi = editor.plugin(BaseFootnotePlugin).api;
      label = fnApi.label({ ref: refId }) ?? label;
      const defEntry = fnApi.definition({ ref: refId });
      if (defEntry) {
        bodyText = getPlainText([defEntry[0]]);
      }
    } catch {
      // Render ref label even when plugin is not explicitly registered.
    }
  }
  return React.createElement(
    'div',
    {
      'data-footnote-def': refId,
      'data-footnote-ref': refId,
      'data-slot': 'paged-footnote-item',
    },
    React.createElement(
      'span',
      { 'data-slot': 'paged-footnote-label' },
      `${label}. `
    ),
    React.createElement(
      'span',
      { 'data-slot': 'paged-footnote-body' },
      bodyText || refId
    )
  );
}

export function PagedFootnotesBand({
  children,
  className,
  dividerClassName,
  editorClassName,
  footnotes,
  introspector: _introspector,
  page,
  pageCount,
  pageIndex,
  rect,
  section: _section,
  sectionIndex,
  sectionPageIndex,
  settings,
  style,
  ...props
}: PagedFootnotesBandProps): ReactElement {
  const items = footnotes ?? page?.footnotes ?? [];
  const resolvedPageIndex = pageIndex ?? page?.index;

  const renderedItems = items.map((item, idx) => {
    const raw = item as { readonly id?: string; readonly ref?: string };
    const refId = raw.ref ?? raw.id ?? String(idx + 1);
    return React.createElement(PagedFootnoteItem, {
      fallbackIndex: idx,
      key: `${refId}-${idx}`,
      refId,
    });
  });

  const mergedStyle = rect
    ? {
        minHeight: rect.height > 0 ? rect.height : undefined,
        width: rect.width > 0 ? rect.width : undefined,
        ...style,
      }
    : style;

  const hasContent = renderedItems.length > 0 || children != null;
  const divider =
    hasContent && (dividerClassName || renderedItems.length > 0)
      ? React.createElement('hr', {
          className: dividerClassName,
          'data-slot': 'paged-footnotes-divider',
        })
      : null;

  const listNode =
    renderedItems.length > 0
      ? React.createElement(
          'div',
          {
            className: editorClassName,
            'data-slot': 'paged-footnotes-list',
          },
          ...renderedItems
        )
      : null;

  return React.createElement(
    'div',
    {
      ...props,
      className,
      'data-footnote-count': items.length,
      'data-page-count': pageCount,
      'data-page-index': resolvedPageIndex,
      'data-paged-footnotes-band': 'true',
      'data-section-index': sectionIndex,
      'data-section-page-index': sectionPageIndex,
      'data-settings-preset': settings?.preset,
      style: mergedStyle,
    },
    divider,
    listNode,
    children
  );
}

export function resolveFootnoteTargetDOMNode(
  editor: Editor,
  key: NodeKey | string
): HTMLElement | null;
export function resolveFootnoteTargetDOMNode(
  footnoteId: NodeKey | string
): HTMLElement | null;
export function resolveFootnoteTargetDOMNode(
  editorOrId: Editor | NodeKey | string,
  key?: NodeKey | string
): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const isEditorArg =
    typeof editorOrId === 'object' &&
    editorOrId !== null &&
    'api' in editorOrId;
  if (isEditorArg && key !== undefined) {
    const resolved = editorOrId.api?.dom?.resolveDOMNode?.(key);
    if (resolved instanceof HTMLElement) return resolved;
  }
  const rawTarget = isEditorArg ? (key ?? '') : editorOrId;
  const targetId = String(rawTarget);
  if (!targetId) return null;
  const escaped = escapeCssAttrValue(targetId);
  return document.querySelector(`[data-footnote-def="${escaped}"]`);
}

export function useFootnoteHostEditor(): Editor {
  return useEditor();
}

const NOOP_SUBSCRIBE = () => () => {};

function computeFootnoteLabel(editor: Editor | null, ref: string): string {
  if (!ref) return '';
  if (editor) {
    try {
      const computed = editor.plugin(BaseFootnotePlugin).api.label({ ref });
      if (computed !== undefined) return computed;
    } catch {
      // Fall through to direct tree ordinal computation.
    }
    const seenRefs: string[] = [];
    const seenSet = new Set<string>();
    const walk = (nodes: readonly unknown[]) => {
      for (const node of nodes) {
        if (!isElementNode(node)) continue;
        if (node.type === 'footnote') {
          const r =
            typeof node.ref === 'string'
              ? node.ref
              : typeof node.footnoteId === 'string'
                ? node.footnoteId
                : '';
          if (r && !seenSet.has(r)) {
            seenSet.add(r);
            seenRefs.push(r);
          }
        }
        walk(node.children);
      }
    };
    walk(editor.read.children());
    const idx = seenRefs.indexOf(ref);
    if (idx !== -1) {
      return formatFootnoteOrdinal(idx + 1, 'decimal');
    }
  }
  return ref;
}

export function useFootnoteLabel(
  input: number | Readonly<{ ref: string }> = 1
): string {
  const editor = useOptionalEditor();
  const numeric = typeof input === 'number' ? String(input) : null;
  const ref =
    numeric === null ? ((input as Readonly<{ ref: string }>).ref ?? '') : '';

  const subscribe = useCallback(
    (onChange: () => void) =>
      editor && numeric === null
        ? editor.subscribe(onChange)
        : NOOP_SUBSCRIBE(),
    [editor, numeric]
  );
  const getSnapshot = useCallback(
    () => (numeric !== null ? numeric : computeFootnoteLabel(editor, ref)),
    [editor, numeric, ref]
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
