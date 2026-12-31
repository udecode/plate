import {
  chainAt,
  componentFacet,
  type DataTransferFormat,
  dataTransferFormatFacet,
  definePlugin,
  domElementSpecFacet,
  draw,
  type Editor,
  elementOf,
  type ElementNode,
  InsertSlice,
  isElementNode,
  keymap,
  type NodeJSON,
  nodeSchema,
  override,
  type Plugin,
  pluginStoreFacet,
  point,
  provide,
  renderStaticFacet,
  replace,
  sliceOf,
  type SlotComponent,
  slotFacet,
  transferFacet,
} from '../../core';
import {
  type PagedFlowIndex,
  type PagedFlowSnapshot,
  paginationFlowSource,
  sameStringSet,
} from '../../pagination/footnote-host';
import {
  createFootnoteHtmlRules,
  defaultFootnoteTransferFormat,
} from './codecs';
import { footnoteInsert } from './commands';
import {
  collectFootnoteIndex,
  collectFootnoteRefsFromNodes,
  extractFootnoteRef,
  footnoteBandRules,
  type FootnoteDefinitionPluginOptions,
  type FootnotePluginOptions,
  type FootnotePluginState,
  isFootnoteDefinitionType,
  nextFootnoteRef,
} from './model';

export {
  clearPendingPagedFootnoteFocus,
  getPagedFootnoteHostEditor,
  getPagedFootnoteOrdinals,
  getPendingPagedFootnoteFocus,
  getProjectedFootnoteTarget,
  isPagedFootnoteHostActive,
  type PagedFlowBlockHint,
  type PagedFlowFootnoteCitation,
  type PagedFlowIndex,
  type PagedFlowMarker,
  type PagedFlowSnapshot,
  type PagedFootnoteItem,
  type PagedFootnoteRenderContext,
  type PagedFootnoteRenderer,
  paginationFlowSource,
  paginationFootnotesRenderer,
  type PendingPagedFootnoteFocus,
  type ProjectedFootnoteTarget,
  registerPagedFootnoteHostLink,
  registerProjectedFootnoteTargets,
  resolveContributedFootnotesRenderer,
  resolveContributedPaginationFlow,
  setPagedFootnoteHostActive,
  setPagedFootnoteOrdinals,
  setPendingPagedFootnoteFocus,
  subscribePagedFootnoteOrdinals,
} from '../../pagination/footnote-host';
export * from './commands';
export type {
  FootnoteAnchor,
  FootnoteDefinitionElement,
  FootnoteDefinitionPluginOptions,
  FootnoteElement,
  FootnoteIndex,
  FootnoteIndexEntry,
  FootnoteInsertInput,
  FootnoteNumbering,
  FootnoteNumberingFormat,
  FootnotePluginOptions,
  FootnotePluginState,
  RenumberFootnotesOptions,
} from './model';
export { formatFootnoteOrdinal } from './model';

/** Model-only footnote citation emitted by `footnotePageFlowIndex` for pagination flow budgets. */
export type FootnotePageFlowCitation = Readonly<{
  definitionKey: string;
  id: string;
}>;
/** Model-only per-block footnote flow hint emitted by `footnotePageFlowIndex`. */
export type FootnotePageFlowBlockHint = Readonly<{
  footnotes: readonly FootnotePageFlowCitation[];
}>;
/** Snapshot produced by `footnotePageFlowIndex`, structurally compatible with `PagedFlowSnapshot`. */
export type FootnotePageFlowSnapshot = Readonly<{
  blocks: ReadonlyMap<string, FootnotePageFlowBlockHint>;
  footnoteDefinitionKeys: ReadonlySet<string>;
}>;

const EMPTY_FLOW: FootnotePageFlowSnapshot = Object.freeze({
  blocks: new Map<string, FootnotePageFlowBlockHint>(),
  footnoteDefinitionKeys: new Set<string>(),
});

const sameFlow = (
  prev: PagedFlowSnapshot,
  next: PagedFlowSnapshot
): boolean => {
  if (prev === next) return true;
  if (
    !sameStringSet(prev.footnoteDefinitionKeys, next.footnoteDefinitionKeys) ||
    prev.blocks.size !== next.blocks.size
  ) {
    return false;
  }
  for (const [key, prevHint] of prev.blocks) {
    const a = prevHint.footnotes ?? [];
    const b = next.blocks.get(key)?.footnotes ?? [];
    if (!next.blocks.has(key) || a.length !== b.length) return false;
    if (a.some((c, i) => c.definitionKey !== b[i].definitionKey)) return false;
  }
  return true;
};

/** Reactive flow index projecting top-level footnote citations and canonical definition keys. */
export const footnotePageFlowIndex: PagedFlowIndex = Object.freeze({
  compute: (ctx: Editor): FootnotePageFlowSnapshot => {
    const index = collectFootnoteIndex(ctx);
    if (index.definitions.length === 0) return EMPTY_FLOW;
    const defKeyByRef = new Map<string, string>();
    const footnoteDefinitionKeys = new Set<string>();
    for (const def of index.definitions) {
      const ref = extractFootnoteRef(def.node);
      if (ref && !defKeyByRef.has(ref)) {
        defKeyByRef.set(ref, def.key);
        footnoteDefinitionKeys.add(def.key);
      }
    }
    if (footnoteDefinitionKeys.size === 0) return EMPTY_FLOW;
    const byBlock = new Map<string, FootnotePageFlowCitation[]>();
    const seen = new Map<string, Set<string>>();
    for (const refEntry of index.references) {
      const defKey = defKeyByRef.get(extractFootnoteRef(refEntry.node));
      if (!defKey) continue;
      const blockKey =
        chainAt(ctx, point(refEntry.pos, refEntry.root))[0]?.key ??
        elementOf(ctx, refEntry.key)?.key;
      if (!blockKey || blockKey === defKey) continue;
      let blockSeen = seen.get(blockKey);
      if (!blockSeen) seen.set(blockKey, (blockSeen = new Set()));
      if (blockSeen.has(defKey)) continue;
      blockSeen.add(defKey);
      let list = byBlock.get(blockKey);
      if (!list) byBlock.set(blockKey, (list = []));
      list.push(Object.freeze({ definitionKey: defKey, id: defKey }));
    }
    const blocks = new Map<string, FootnotePageFlowBlockHint>();
    for (const [key, list] of byBlock) {
      blocks.set(key, Object.freeze({ footnotes: Object.freeze(list) }));
    }
    return Object.freeze({ blocks, footnoteDefinitionKeys });
  },
  equals: sameFlow,
  name: 'footnote.pageFlow',
});

const escapeHtmlAttr = (v: string): string =>
  v
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');

const extractFootnoteId = (node: ElementNode): string | undefined =>
  typeof node.footnoteId === 'string'
    ? node.footnoteId
    : typeof node.ref === 'string'
      ? node.ref
      : undefined;

function appendUiPlugins(
  plugins: Plugin[],
  type: string,
  options: Readonly<{
    readonly component?: unknown;
    readonly slots?: Readonly<Record<string, SlotComponent>>;
  }>
): void {
  if (options.component != null) {
    plugins.push(
      provide(componentFacet, { component: options.component, type })
    );
  }
  for (const component of Object.values(options.slots ?? {})) {
    plugins.push(provide(slotFacet, component));
  }
}

/** Headless plugin providing inline footnote references, numbering, and commands. */
export const FootnotePlugin = definePlugin<FootnotePluginOptions>({
  build: ({ options }) => {
    const refType = options.type ?? 'footnoteReference';
    const plugins: Plugin[] = [
      ...nodeSchema(
        {
          group: 'inline',
          inline: true,
          properties: {
            footnoteId: { kind: 'string' },
            ref: { kind: 'string' },
          },
          type: refType,
          void: true,
        },
        'footnote'
      ),
      provide(pluginStoreFacet, {
        initialState: (): FootnotePluginState => ({
          numbering:
            options.initialState?.numbering ?? options.numbering ?? 'literal',
          numberingFormat:
            options.initialState?.numberingFormat ??
            options.numberingFormat ??
            'decimal',
        }),
        initialViewState: () => ({}),
        key: 'footnote',
      }),
      paginationFlowSource.provide(footnotePageFlowIndex, 'footnote'),
      provide(transferFacet, {
        allow: (op, at, state) => {
          if (op !== 'move' || !at) return true;
          for (const entry of state.doc.nodes(at)) {
            if (
              isElementNode(entry[2]) &&
              isFootnoteDefinitionType(entry[2].type)
            ) {
              return false;
            }
          }
          return true;
        },
        pluginKey: 'footnote',
      }),
      provide(domElementSpecFacet, {
        renderer: (el) =>
          draw({
            attrs: {
              'data-editor-html-footnote-ref': extractFootnoteRef(el),
              'data-footnote-id': extractFootnoteId(el),
            },
            children: [],
            tag: 'sup',
          }),
        type: refType,
      }),
      ...createFootnoteHtmlRules(refType),
      provide(dataTransferFormatFacet, defaultFootnoteTransferFormat),
      provide(renderStaticFacet, {
        options: options as Readonly<Record<string, unknown>>,
        render: (node) => {
          const id = escapeHtmlAttr(
            isElementNode(node) ? (extractFootnoteId(node) ?? '') : ''
          );
          return `<sup data-footnote-id="${id}" data-editor-html-footnote-ref="${id}"></sup>`;
        },
        type: refType,
      }),
      keymap('footnote', {
        insert: {
          handler: ({ editor }: { readonly editor: Editor }): boolean =>
            footnoteInsert(editor, { focusDefinition: true }),
          keys: 'mod+alt+f',
        },
      }),
      override(InsertSlice, ({ input, next, tx }) => {
        const content = input.value.children;
        if (content.length === 0) return next(input);
        const defNodes: ElementNode[] = [];
        const splitDefs = (node: NodeJSON): NodeJSON[] => {
          if (!isElementNode(node)) return [node];
          if (isFootnoteDefinitionType(node.type)) {
            defNodes.push(node);
            return [];
          }
          return [{ ...node, children: node.children.flatMap(splitDefs) }];
        };
        const bodyNodes = content.flatMap(splitDefs);
        if (defNodes.length === 0) return next(input);
        const { used } = collectFootnoteIndex(tx);
        const incoming = collectFootnoteRefsFromNodes(bodyNodes, refType);
        const mapping = new Map<string, string>();
        for (const node of defNodes) {
          const ref = extractFootnoteRef(node);
          if (!incoming.has(ref) || mapping.has(ref)) continue;
          let nextRef = ref;
          if (used.has(ref)) {
            if (/^\d+$/u.test(ref)) nextRef = nextFootnoteRef(used);
            else {
              let n = 2;
              while (used.has(`${ref}-${n}`)) n += 1;
              nextRef = `${ref}-${n}`;
            }
          }
          mapping.set(ref, nextRef);
          used.add(nextRef);
        }
        const remap = (nodes: readonly NodeJSON[]): NodeJSON[] =>
          nodes.map((node) => {
            if (!isElementNode(node)) return node;
            const ref =
              node.type === refType ||
              node.type === 'footnoteReference' ||
              isFootnoteDefinitionType(node.type)
                ? mapping.get(extractFootnoteRef(node))
                : undefined;
            return {
              ...node,
              ...(ref ? { ref } : {}),
              children: remap(node.children),
            };
          });
        const remappedBody = remap(bodyNodes);
        const remappedDefs = remap(defNodes);
        if (remappedBody.length > 0) {
          next(sliceOf(remappedBody, input.openStart, input.openEnd));
        }
        if (remappedDefs.length > 0) {
          const endPos = tx.state.doc.size();
          replace(tx, endPos, endPos, undefined, remappedDefs);
        }
        return true;
      }),
    ];
    if (Array.isArray(options.dataTransferFormats)) {
      for (const fmt of options.dataTransferFormats) {
        if (fmt) {
          plugins.push(
            provide(
              dataTransferFormatFacet,
              fmt as unknown as DataTransferFormat
            )
          );
        }
      }
    }
    appendUiPlugins(plugins, refType, options);
    return plugins;
  },
  key: 'footnote',
  options: {},
});

/** Headless plugin defining footnote definition blocks and HTML codecs. */
export const FootnoteDefinitionPlugin =
  definePlugin<FootnoteDefinitionPluginOptions>({
    build: ({ options }) => {
      const plugins: Plugin[] = [
        ...nodeSchema(
          {
            content: 'block+',
            group: 'block',
            properties: {
              footnoteId: { kind: 'string' },
              ref: { kind: 'string' },
            },
            type: 'footnoteDefinition',
          },
          'footnoteDefinition'
        ),
        provide(domElementSpecFacet, {
          renderer: (el) =>
            draw({
              attrs: {
                'data-editor-html-footnote-definition': extractFootnoteRef(el),
                'data-footnote-def': extractFootnoteId(el),
              },
              tag: 'div',
            }),
          type: 'footnoteDefinition',
        }),
        ...createFootnoteHtmlRules(),
        ...footnoteBandRules,
        provide(renderStaticFacet, {
          options: options as Readonly<Record<string, unknown>>,
          render: (node, childrenHtml) => {
            const id = escapeHtmlAttr(
              isElementNode(node) ? (extractFootnoteId(node) ?? '') : ''
            );
            return `<div data-footnote-def="${id}" data-editor-html-footnote-definition="${id}">${childrenHtml}</div>`;
          },
          type: 'footnoteDefinition',
        }),
      ];
      if (options.initialState !== undefined) {
        plugins.push(
          provide(pluginStoreFacet, {
            initialState: options.initialState,
            key: 'footnoteDefinition',
          })
        );
      }
      appendUiPlugins(plugins, 'footnoteDefinition', options);
      return plugins;
    },
    key: 'footnoteDefinition',
    options: {},
  });

/** Configuration options for creating a page-scoped footnotes filter. */
export type PageFootnotesLensOptions = Readonly<{
  name?: string;
  readOnly?: boolean;
  root?: string;
}>;

/** Creates a helper projecting footnote definitions matching `refs` or extracted from `nodes`. */
export function createPageFootnotesLens(
  refsOrNodes: readonly string[] | readonly NodeJSON[],
  options?: PageFootnotesLensOptions
) {
  const isRefs = refsOrNodes.length === 0 || typeof refsOrNodes[0] === 'string';
  const refOrder: string[] = isRefs
    ? Array.from(new Set(refsOrNodes as readonly string[]))
    : [];
  const refSet = new Set(refOrder);
  const definitions = new Map<string, NodeJSON>();
  if (!isRefs) {
    const walk = (list: readonly NodeJSON[]) => {
      for (const n of list) {
        if (!isElementNode(n)) continue;
        const id = extractFootnoteId(n);
        if (isFootnoteDefinitionType(n.type) && id !== undefined) {
          definitions.set(id, n);
          if (!refSet.has(id)) {
            refSet.add(id);
            refOrder.push(id);
          }
        }
        walk(n.children);
      }
    };
    walk(refsOrNodes as readonly NodeJSON[]);
  }
  return {
    getDefinition: (id: string): NodeJSON | null => definitions.get(id) ?? null,
    listIds: (): string[] => [...refOrder],
    name: options?.name ?? 'footnote:page',
    project: (nodes: readonly NodeJSON[]): readonly NodeJSON[] => {
      const byRef = new Map<string, NodeJSON>();
      for (const child of nodes) {
        if (!isElementNode(child) || !isFootnoteDefinitionType(child.type)) {
          continue;
        }
        const ref = extractFootnoteRef(child);
        if (ref && refSet.has(ref) && !byRef.has(ref)) byRef.set(ref, child);
      }
      return refOrder.flatMap((ref) => byRef.get(ref) ?? []);
    },
    readOnly: options?.readOnly === true,
  };
}
