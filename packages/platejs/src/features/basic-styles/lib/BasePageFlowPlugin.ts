import {
  defineIndex,
  definePlugin,
  type Element,
  ElementApi,
  locateAt,
  type Location,
  type NodeMatchPredicate,
  type NodeSelection,
  PLUGINS,
  property,
  schema,
  SelectionApi,
  target,
  txLocate,
  type DefinitionOf,
} from '../../../core';
import { hasNonWritableAt } from '../../../facade';
import { paginationFlowSource } from '../../../internal/plugin/pagedFootnotes.internal';
import { formatting } from './BaseFormattingPlugin';

const KEEP_WITH_NEXT_ATTR = 'data-editor-keep-with-next';
const KEEP_LINES_TOGETHER_ATTR = 'data-editor-keep-lines-together';
const PAGE_BREAK_BEFORE_ATTR = 'data-editor-page-break-before';
const WIDOW_CONTROL_ATTR = 'data-editor-widow-control';

/** Options for updating block-level pagination flow properties. */
export type PageFlowChangeOptions = Readonly<{
  at?: Location | NodeSelection;
  match?: NodeMatchPredicate<Element>;
  mode?: 'all' | 'highest' | 'lowest';
}>;

/** Persisted block-level pagination flow properties. */
export type PageFlowProps = Readonly<{
  keepLinesTogether?: boolean;
  keepWithNext?: boolean;
  pageBreakBefore?: boolean;
  widowControl?: boolean;
}>;

const normalizePageFlow = (
  value: Readonly<Record<string, unknown>> | undefined
): PageFlowProps => {
  if (!value) return {};

  return {
    ...(typeof value.keepLinesTogether === 'boolean'
      ? { keepLinesTogether: value.keepLinesTogether }
      : {}),
    ...(typeof value.keepWithNext === 'boolean'
      ? { keepWithNext: value.keepWithNext }
      : {}),
    ...(typeof value.pageBreakBefore === 'boolean'
      ? { pageBreakBefore: value.pageBreakBefore }
      : {}),
    ...(typeof value.widowControl === 'boolean'
      ? { widowControl: value.widowControl }
      : {}),
  };
};

const isAvoidBreak = (value: string): boolean => {
  const normalized = value.trim().toLowerCase();

  return normalized === 'avoid' || normalized === 'avoid-page';
};

const isPageBreak = (value: string): boolean => {
  const normalized = value.trim().toLowerCase();

  return normalized === 'page' || normalized === 'always';
};

type PageFlowBlockHint = Readonly<{
  keepLinesTogether?: true;
  keepWithNext?: true;
  pageBreakBefore?: true;
}>;

type PageFlowPaginationSnapshot = Readonly<{
  blocks: ReadonlyMap<string, PageFlowBlockHint>;
}>;

const EMPTY_PAGE_FLOW_PAGINATION: PageFlowPaginationSnapshot = Object.freeze({
  blocks: new Map<string, PageFlowBlockHint>(),
});

// Cache the 7 non-empty combinations of boolean flow flags so large documents
// share immutable hint objects without per-block allocations.
const PAGE_FLOW_HINT_POOL: readonly PageFlowBlockHint[] = Array.from(
  { length: 8 },
  (_, mask) =>
    Object.freeze({
      ...(mask & 1 ? { pageBreakBefore: true as const } : {}),
      ...(mask & 2 ? { keepWithNext: true as const } : {}),
      ...(mask & 4 ? { keepLinesTogether: true as const } : {}),
    })
);

const samePageFlowPagination = (
  prev: PageFlowPaginationSnapshot,
  next: PageFlowPaginationSnapshot
): boolean => {
  if (prev === next) return true;
  if (prev.blocks.size !== next.blocks.size) return false;
  for (const [key, prevHint] of prev.blocks) {
    if (next.blocks.get(key) !== prevHint) return false;
  }

  return true;
};

const pageFlowPaginationIndex = defineIndex<PageFlowPaginationSnapshot>(
  'pageFlow.pagination',
  {
    compute: (ctx): PageFlowPaginationSnapshot => {
      const children = ctx.nodes.children();
      let blocks: Map<string, PageFlowBlockHint> | null = null;

      for (const child of children) {
        if (!ElementApi.isElement(child)) continue;
        const record = child as Readonly<Record<string, unknown>>;
        const mask =
          (record.pageBreakBefore === true ? 1 : 0) |
          (record.keepWithNext === true ? 2 : 0) |
          (record.keepLinesTogether === true ? 4 : 0);

        if (mask === 0) continue;
        const key = ctx.key(child);

        if (!key) continue;
        const hint = PAGE_FLOW_HINT_POOL[mask];

        if (!hint) continue;
        blocks ??= new Map<string, PageFlowBlockHint>();
        blocks.set(key, hint);
      }

      if (!blocks) return EMPTY_PAGE_FLOW_PAGINATION;

      return Object.freeze({ blocks });
    },
    equals: samePageFlowPagination,
  }
);

/**
 * Word-style block pagination flow controls (`keepWithNext`, `keepLinesTogether`,
 * `pageBreakBefore`, and `widowControl`). Emits neutral `data-editor-*` attributes
 * and print CSS break hints read by live pagination and `@media print`.
 */
export const BasePageFlowPlugin = definePlugin(PLUGINS.pageFlow, {
  contributions: [
    formatting.of({
      block: ['keepWithNext', 'keepLinesTogether', 'widowControl'],
    }),
    paginationFlowSource.of(pageFlowPaginationIndex),
  ],
  inject: {
    isBlock: true,
    nodeProps: {
      transformProps: ({ element, props }) => {
        if (!element) return props;

        const flow = normalizePageFlow(element);
        const nextStyle: Record<string, unknown> = {
          ...(props.style as Record<string, unknown> | undefined),
        };
        let hasStyle = Object.keys(nextStyle).length > 0;

        if (flow.keepWithNext === true) {
          nextStyle.breakAfter = 'avoid';
          hasStyle = true;
        }
        if (flow.keepLinesTogether === true) {
          nextStyle.breakInside = 'avoid';
          hasStyle = true;
        }
        if (flow.pageBreakBefore === true) {
          nextStyle.breakBefore = 'page';
          hasStyle = true;
        }

        const nextProps: Record<string, unknown> = {
          ...props,
          ...(flow.keepWithNext === undefined
            ? {}
            : { [KEEP_WITH_NEXT_ATTR]: String(flow.keepWithNext) }),
          ...(flow.keepLinesTogether === undefined
            ? {}
            : { [KEEP_LINES_TOGETHER_ATTR]: String(flow.keepLinesTogether) }),
          ...(flow.pageBreakBefore === undefined
            ? {}
            : { [PAGE_BREAK_BEFORE_ATTR]: String(flow.pageBreakBefore) }),
          ...(flow.widowControl === undefined
            ? {}
            : { [WIDOW_CONTROL_ATTR]: String(flow.widowControl) }),
          ...(hasStyle ? { style: nextStyle } : {}),
        };

        return nextProps;
      },
    },
  },
  schema: {
    properties: {
      keepLinesTogether: schema.elementProperty(property.boolean(), {
        target: target.group('core:block-content'),
        typeChange: 'preserve-if-allowed',
      }),
      keepWithNext: schema.elementProperty(property.boolean(), {
        target: target.group('core:block-content'),
        typeChange: 'preserve-if-allowed',
      }),
      pageBreakBefore: schema.elementProperty(property.boolean(), {
        split: 'drop',
        target: target.group('core:block-content'),
        typeChange: 'preserve-if-allowed',
      }),
      widowControl: schema.elementProperty(property.boolean(), {
        target: target.group('core:block-content'),
        typeChange: 'preserve-if-allowed',
      }),
    },
  },
  update: ({ editor, tx }) => {
    const setBooleanProp = (
      key: keyof PageFlowProps,
      value: boolean | null,
      options: PageFlowChangeOptions = {}
    ): boolean => {
      const { at, match, mode = 'lowest' } = options;
      const root = tx.view.root();
      const entries = tx.nodes.blocks({
        ...(at === undefined ? {} : { at }),
        match: (node, path) =>
          ElementApi.isElement(node) &&
          tx.schema.property({
            key,
            placement: 'element',
            type: node.type,
          }) !== undefined &&
          (!match || match(node, path)),
        mode,
      });

      if (entries.length === 0) return false;

      let changed = false;

      for (const [node, path] of entries) {
        if (!ElementApi.isElement(node)) continue;
        if (
          hasNonWritableAt(
            editor,
            SelectionApi.nodes([path], {
              mode: 'block',
              ...(root ? { root } : {}),
            })
          )
        ) {
          continue;
        }

        const nodeKey = tx.key(node);

        if (!nodeKey) continue;

        const current = (node as Record<string, unknown>)[key];

        if (value === null) {
          if (current !== undefined) {
            tx.nodes.unset(key, { at: nodeKey });
            changed = true;
          }
        } else if (current !== value) {
          tx.nodes.set({ [key]: value }, { at: nodeKey });
          changed = true;
        }
      }

      return changed;
    };

    const clear = (options: PageFlowChangeOptions = {}): boolean => {
      const { at, match, mode = 'lowest' } = options;
      const root = tx.view.root();
      const entries = tx.nodes.blocks({
        ...(at === undefined ? {} : { at }),
        match: (node, path) =>
          ElementApi.isElement(node) && (!match || match(node, path)),
        mode,
      });

      if (entries.length === 0) return false;

      const keys: Array<keyof PageFlowProps> = [
        'keepWithNext',
        'keepLinesTogether',
        'pageBreakBefore',
        'widowControl',
      ];
      let changed = false;

      for (const [node, path] of entries) {
        if (!ElementApi.isElement(node)) continue;
        if (
          hasNonWritableAt(
            editor,
            SelectionApi.nodes([path], {
              mode: 'block',
              ...(root ? { root } : {}),
            })
          )
        ) {
          continue;
        }

        const nodeKey = tx.key(node);

        if (!nodeKey) continue;

        const present = keys.filter(
          (key) => (node as Record<string, unknown>)[key] !== undefined
        );

        if (present.length > 0) {
          tx.nodes.unset(present, { at: nodeKey });
          changed = true;
        }
      }

      return changed;
    };

    return {
      clear: txLocate(locateAt(0), clear),
      setKeepLinesTogether: txLocate(
        locateAt(1),
        (value: boolean | null, options?: PageFlowChangeOptions) =>
          setBooleanProp('keepLinesTogether', value, options)
      ),
      setKeepWithNext: txLocate(
        locateAt(1),
        (value: boolean | null, options?: PageFlowChangeOptions) =>
          setBooleanProp('keepWithNext', value, options)
      ),
      setPageBreakBefore: txLocate(
        locateAt(1),
        (value: boolean | null, options?: PageFlowChangeOptions) =>
          setBooleanProp('pageBreakBefore', value, options)
      ),
      setWidowControl: txLocate(
        locateAt(1),
        (value: boolean | null, options?: PageFlowChangeOptions) =>
          setBooleanProp('widowControl', value, options)
      ),
    };
  },
  formats: ({ defineFormats }) =>
    defineFormats({
      docx: [
        {
          decode: ({ props }) =>
            typeof props.keepNext === 'boolean' ? props.keepNext : undefined,
          encode: ({ value }) =>
            typeof value === 'boolean' ? { keepNext: value } : null,
          property: 'keepWithNext',
        },
        {
          decode: ({ props }) =>
            typeof props.keepLines === 'boolean' ? props.keepLines : undefined,
          encode: ({ value }) =>
            typeof value === 'boolean' ? { keepLines: value } : null,
          property: 'keepLinesTogether',
        },
        {
          decode: ({ props }) =>
            typeof props.pageBreakBefore === 'boolean'
              ? props.pageBreakBefore
              : undefined,
          encode: ({ value }) =>
            value === true ? { pageBreakBefore: true } : null,
          property: 'pageBreakBefore',
        },
        {
          // Word turns widow control on by default; only the explicit opt-out is stored.
          decode: ({ props }) =>
            props.widowControl === false ? false : undefined,
          encode: ({ value }) =>
            typeof value === 'boolean' ? { widowControl: value } : null,
          property: 'widowControl',
        },
      ],
      html: {
        decode: ({ element, preserve }) => {
          const readAttr = (attr: string): boolean | undefined => {
            const raw = element.getAttribute(attr);

            if (raw !== 'true' && raw !== 'false') return undefined;
            preserve(attr);

            return raw === 'true';
          };

          const keepWithNext =
            readAttr(KEEP_WITH_NEXT_ATTR) ??
            (isAvoidBreak(element.style.breakAfter) ||
            isAvoidBreak(element.style.getPropertyValue('page-break-after'))
              ? true
              : undefined);
          const keepLinesTogether =
            readAttr(KEEP_LINES_TOGETHER_ATTR) ??
            (isAvoidBreak(element.style.breakInside) ||
            isAvoidBreak(element.style.getPropertyValue('page-break-inside'))
              ? true
              : undefined);
          const pageBreakBefore =
            readAttr(PAGE_BREAK_BEFORE_ATTR) ??
            (isPageBreak(element.style.breakBefore) ||
            isPageBreak(element.style.getPropertyValue('page-break-before'))
              ? true
              : undefined);
          const widowControl = readAttr(WIDOW_CONTROL_ATTR);

          const result: Record<string, boolean> = {
            ...(keepWithNext === undefined ? {} : { keepWithNext }),
            ...(keepLinesTogether === undefined ? {} : { keepLinesTogether }),
            ...(pageBreakBefore === undefined ? {} : { pageBreakBefore }),
            ...(widowControl === undefined ? {} : { widowControl }),
          };

          return Object.keys(result).length > 0 ? result : undefined;
        },
        encode: ({ preserve, values }) => {
          const flow = normalizePageFlow(values);
          const attributes: Record<string, string> = {};
          const style: Record<string, string> = {};

          if (flow.keepWithNext !== undefined) {
            attributes[KEEP_WITH_NEXT_ATTR] = String(flow.keepWithNext);
            if (flow.keepWithNext) style.breakAfter = 'avoid';
            preserve('keepWithNext');
          }
          if (flow.keepLinesTogether !== undefined) {
            attributes[KEEP_LINES_TOGETHER_ATTR] = String(
              flow.keepLinesTogether
            );
            if (flow.keepLinesTogether) style.breakInside = 'avoid';
            preserve('keepLinesTogether');
          }
          if (flow.pageBreakBefore !== undefined) {
            attributes[PAGE_BREAK_BEFORE_ATTR] = String(flow.pageBreakBefore);
            if (flow.pageBreakBefore) style.breakBefore = 'page';
            preserve('pageBreakBefore');
          }
          if (flow.widowControl !== undefined) {
            attributes[WIDOW_CONTROL_ATTR] = String(flow.widowControl);
            preserve('widowControl');
          }

          if (
            Object.keys(attributes).length === 0 &&
            Object.keys(style).length === 0
          ) {
            return null;
          }

          return {
            ...(Object.keys(attributes).length > 0 ? { attributes } : {}),
            ...(Object.keys(style).length > 0 ? { style } : {}),
          };
        },
        match: [
          { attributes: { [KEEP_WITH_NEXT_ATTR]: true } },
          { attributes: { [KEEP_LINES_TOGETHER_ATTR]: true } },
          { attributes: { [PAGE_BREAK_BEFORE_ATTR]: true } },
          { attributes: { [WIDOW_CONTROL_ATTR]: true } },
          { style: { breakAfter: '*' } },
          { style: { pageBreakAfter: '*' } },
          { style: { breakInside: '*' } },
          { style: { pageBreakInside: '*' } },
          { style: { breakBefore: '*' } },
          { style: { pageBreakBefore: '*' } },
        ],
      },
    }),
});

/** Plugin definition type for `BasePageFlowPlugin`. */
export type PageFlowDefinition = DefinitionOf<typeof BasePageFlowPlugin>;
