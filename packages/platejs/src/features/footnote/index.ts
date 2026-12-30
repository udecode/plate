import {
  componentFacet,
  type DataTransferFormat,
  dataTransferFormatFacet,
  definePlugin,
  domElementSpecFacet,
  draw,
  type Editor,
  type ElementNode,
  InsertSlice,
  isElementNode,
  keymap,
  type NodeJSON,
  nodeSchema,
  override,
  type Plugin,
  pluginStoreFacet,
  provide,
  renderStaticFacet,
  replace,
  sliceOf,
  slotFacet,
  transferFacet,
} from '../../core';
import {
  createFootnoteDefinitionHtmlRule,
  createFootnoteReferenceHtmlRule,
  defaultFootnoteTransferFormat,
} from './codecs';
import { footnoteInsert } from './commands';
import {
  collectFootnoteIndex,
  collectFootnoteRefsFromNodes,
  extractFootnoteRef,
  type FootnoteDefinitionPluginOptions,
  type FootnotePluginOptions,
  type FootnotePluginState,
  isFootnoteDefinitionType,
  nextFootnoteRef,
} from './model';
import { footnotePageFlowIndex, paginationFlowSource } from './paged';

export {
  footnoteAnchor,
  footnoteCreateDefinition,
  footnoteDefinition,
  footnoteDefinitions,
  footnoteInsert,
  footnoteIsDuplicateDefinition,
  footnoteLabel,
  footnoteNextRef,
  footnoteNormalizeDuplicateDefinition,
  footnoteReferences,
  footnoteRefs,
  footnoteRenumber,
  footnoteSelectDefinition,
  footnoteSelectReference,
} from './commands';
export {
  type FootnoteAnchor,
  type FootnoteDefinitionElement,
  type FootnoteDefinitionPluginOptions,
  type FootnoteElement,
  type FootnoteIndex,
  type FootnoteIndexEntry,
  type FootnoteInsertInput,
  type FootnoteNumbering,
  type FootnoteNumberingFormat,
  type FootnotePluginOptions,
  type FootnotePluginState,
  formatFootnoteOrdinal,
  type RenumberFootnotesOptions,
} from './model';
export {
  clearPendingPagedFootnoteFocus,
  type FootnotePageFlowBlockHint,
  type FootnotePageFlowCitation,
  footnotePageFlowIndex,
  type FootnotePageFlowSnapshot,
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
} from './paged';

function escapeHtmlAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

const defaultFootnoteOptions: FootnotePluginOptions = {
  dataTransferFormats: undefined,
  numbering: undefined,
  numberingFormat: undefined,
  render: undefined,
  slots: undefined,
};

const defaultFootnoteDefinitionOptions: FootnoteDefinitionPluginOptions = {
  slots: undefined,
};

function extractFootnoteId(node: ElementNode): string | undefined {
  if (typeof node.footnoteId === 'string') return node.footnoteId;
  if (typeof node.ref === 'string') return node.ref;
  return undefined;
}

function appendComponentAndSlotPlugins(
  plugins: Plugin[],
  type: string,
  options: Readonly<{
    readonly component?: unknown;
    readonly slots?: Readonly<Record<string, unknown>>;
  }>
): void {
  if (options.component != null) {
    plugins.push(
      provide(componentFacet, { component: options.component, type })
    );
  }
  if (options.slots && typeof options.slots === 'object') {
    for (const component of Object.values(options.slots)) {
      if (typeof component === 'function') {
        plugins.push(provide(slotFacet, component));
      }
    }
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
            const node = entry[2];
            if (isElementNode(node) && isFootnoteDefinitionType(node.type)) {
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
      ...createFootnoteReferenceHtmlRule(refType),
      provide(dataTransferFormatFacet, defaultFootnoteTransferFormat),
      provide(renderStaticFacet, {
        options: options as Readonly<Record<string, unknown>>,
        render: (node) => {
          const id = isElementNode(node) ? (extractFootnoteId(node) ?? '') : '';
          return `<sup data-footnote-id="${escapeHtmlAttr(id)}" data-editor-html-footnote-ref="${escapeHtmlAttr(id)}"></sup>`;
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
    appendComponentAndSlotPlugins(plugins, refType, options);
    return plugins;
  },
  key: 'footnote',
  options: defaultFootnoteOptions,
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
        ...createFootnoteDefinitionHtmlRule(),
        provide(renderStaticFacet, {
          options: options as Readonly<Record<string, unknown>>,
          render: (node, childrenHtml) => {
            const id = isElementNode(node)
              ? (extractFootnoteId(node) ?? '')
              : '';
            return `<div data-footnote-def="${escapeHtmlAttr(id)}" data-editor-html-footnote-definition="${escapeHtmlAttr(id)}">${childrenHtml}</div>`;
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
      appendComponentAndSlotPlugins(plugins, 'footnoteDefinition', options);
      return plugins;
    },
    key: 'footnoteDefinition',
    options: defaultFootnoteDefinitionOptions,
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
  const refSet = new Set<string>(refOrder);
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
