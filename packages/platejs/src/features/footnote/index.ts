import {
  type CapabilitySlot,
  capabilityFacet,
  childrenGet,
  type CommitAdmission,
  type CommitDraft,
  componentFacet,
  dataTransferFormatFacet,
  definePlugin,
  type Descendant,
  type DocumentValue,
  domElementSpecFacet,
  type Editor,
  type EditorLensPort,
  type ElementNode,
  getNodeAtDoc,
  getPlainText,
  HOOK_BEFORE_COMMIT,
  HOOK_PROJECT_READ,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  keymap,
  nodeGet,
  nodeSchema,
  nodesInsert,
  nodesReplaceChildren,
  override,
  type Path,
  pathEquals,
  type Plugin,
  type PluginDataTransferFormatDeclaration,
  type PluginHandle,
  type PluginNode,
  pluginStoreFacet,
  pointsEnd,
  pointsStart,
  provide,
  type Range,
  rangeEdges,
  type ReadView,
  renderStaticFacet,
  ReplaceSlice,
  type Selection,
  selectionGet,
  sliceExportFacet,
  sliceReplace,
  slotFacet,
  transferVeto,
} from '../../core';
import { defineBuiltinPlugin } from '../../core/plugin';
import { withReadProjection } from '../../core/read-projection';
import { escapeHtmlAttr } from '../../core/render-values';
import { createView } from '../../core/scope';
import { SCOPE_VIEW_FACTORY } from '../../core/view-local-ports';
import { wrapProjectedTransaction } from '../../lens/scope-projection';
import {
  createFootnoteDefinitionHtmlRule,
  createFootnoteDefinitionMarkdownRule,
  createFootnoteReferenceHtmlRule,
  createFootnoteReferenceMarkdownRule,
  defaultFootnoteTransferFormat,
} from './codecs';
import { footnoteInsert } from './commands';
import {
  collectFootnoteIndexFromNodes,
  extractFootnoteRef,
  type FootnoteDefinitionPluginOptions,
  type FootnotePluginOptions,
  type FootnotePluginState,
  isFootnoteDefinitionType,
  nextFootnoteRef,
  resolveFootnoteTxEditor,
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

const footnoteProperties = {
  ref: { kind: 'string', validate: (value: string) => value.trim().length > 0 },
};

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
  pluginKey: string,
  type: string,
  options: Readonly<{
    readonly component?: unknown;
    readonly slots?: Readonly<Record<string, unknown>>;
  }>
): void {
  if (options.component != null) {
    plugins.push(
      provide(componentFacet, {
        component: options.component,
        pluginKey,
        type,
      })
    );
  }
  if (options.slots && typeof options.slots === 'object') {
    for (const [name, component] of Object.entries(options.slots)) {
      if (component != null) {
        plugins.push(provide(slotFacet, { component, name, pluginKey }));
      }
    }
  }
}

function isEmptyParagraphNode(node: Descendant): boolean {
  return (
    isElementNode(node) &&
    node.type === 'paragraph' &&
    getPlainText([node]) === ''
  );
}

function findEndMatterInsertIndex(nodes: readonly Descendant[]): number {
  let lastNonEmpty = nodes.length - 1;
  while (lastNonEmpty >= 0 && isEmptyParagraphNode(nodes[lastNonEmpty])) {
    lastNonEmpty -= 1;
  }
  return lastNonEmpty + 1;
}

const containsDefinition = (node: Descendant): boolean =>
  isElementNode(node) &&
  (node.type === 'footnoteDefinition' ||
    node.children.some(containsDefinition));

function vetoNestedDefinition({
  edge,
  from,
  fromRoot,
  payload,
  side,
  target: [target, path],
}: {
  edge: string;
  from: Editor;
  fromRoot?: string;
  payload:
    | { kind: 'nodes'; nodes: readonly ElementNode[] }
    | { kind: 'text'; range: Range };
  side?: 'start' | 'end';
  target: readonly [ElementNode, Path];
}) {
  if (side && containsDefinition(target)) return true;
  if (
    !side &&
    path.length === 1 &&
    (edge !== 'inside' || payload.kind === 'text')
  ) {
    return false;
  }
  if (payload.kind === 'nodes') return payload.nodes.some(containsDefinition);
  const [start, end] = rangeEdges(payload.range);
  return (
    start.path[0] !== end.path[0] &&
    childrenGet(from, fromRoot)
      .slice(start.path[0] + 1, end.path[0] + 1)
      .some(containsDefinition)
  );
}

/** Headless plugin providing inline footnote references, numbering, and commands. */
export const FootnotePlugin = defineBuiltinPlugin<FootnotePluginOptions>({
  build: ({ options }) => {
    const refType = options.type ?? 'footnoteReference';
    const plugins: Plugin[] = [
      nodeSchema(
        {
          blockContent: false,
          inline: true,
          object: true,
          properties: footnoteProperties,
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
      paginationFlowSource.of(footnotePageFlowIndex),
      transferVeto.of(vetoNestedDefinition),
      provide(domElementSpecFacet, {
        renderer: (el) => ({
          attrs: {
            'data-editor-html-footnote-ref': extractFootnoteRef(el),
            'data-footnote-id': extractFootnoteId(el),
          },
          tag: 'sup',
          void: true,
        }),
        type: refType,
      }),
      createFootnoteReferenceHtmlRule(refType),
      createFootnoteReferenceMarkdownRule(),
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
      provide(sliceExportFacet, ({ editor, input, next }) => {
        const base = next();
        const sel = (input as { selection?: Selection }).selection;
        if (sel?.kind !== 'text') return base;
        const [start, end] = rangeEdges(sel);
        const last = nodeGet(editor, [end.path[0]], sel.root);
        if (!isElementNode(last) || last.type !== 'footnoteDefinition') {
          return base;
        }
        if (
          start.path[0] === end.path[0] &&
          pathEquals(start.path, end.path) &&
          base.content.length === 1 &&
          isTextNode(base.content[0])
        ) {
          return {
            ...base,
            content: [{ type: 'paragraph', children: base.content }],
            openStart: 1,
            openEnd: 1,
          };
        }
        const edge = pointsEnd(editor, [end.path[0]], sel.root);
        if (
          edge &&
          pathEquals(edge.path, end.path) &&
          edge.offset === end.offset
        ) {
          const first = pointsStart(editor, [start.path[0]], sel.root);
          return {
            ...base,
            openEnd: 0,
            openStart:
              first &&
              pathEquals(first.path, start.path) &&
              first.offset === start.offset
                ? 0
                : base.openStart,
          };
        }
        return base;
      }),
      override(ReplaceSlice, ({ input, next, tx }) => {
        const slice = (
          input as {
            readonly slice?: {
              readonly content?: readonly Descendant[];
              readonly openEnd?: number;
              readonly openStart?: number;
            };
          }
        )?.slice;
        const content = slice?.content;
        if (!slice || !Array.isArray(content) || content.length === 0) {
          return next();
        }

        const defNodes: ElementNode[] = [];
        const split = (node: Descendant): Descendant[] => {
          if (!isElementNode(node)) return [node];
          if (isFootnoteDefinitionType(node.type)) {
            defNodes.push(node);
            return [];
          }
          const children = node.children.flatMap(split);
          if (!children.length && node.type === 'tableCell') {
            children.push({ type: 'paragraph', children: [{ text: '' }] });
          }
          return [{ ...node, children }];
        };
        const bodyNodes = content.flatMap(split);
        const cmdEditor = resolveFootnoteTxEditor(tx);
        const sel =
          tx.selection() ?? (cmdEditor ? selectionGet(cmdEditor) : null);
        if (
          !defNodes.length &&
          !(
            sel?.kind === 'node' &&
            sel.paths.length &&
            slice.openStart === 1 &&
            slice.openEnd === 1 &&
            sel.paths.every(
              (path) => nodeGet(tx, path, sel.root)?.type === 'tableCell'
            )
          )
        ) {
          return next();
        }
        const selRoot = input.root ?? sel?.root ?? cmdEditor?.state.root;
        const { used } = collectFootnoteIndexFromNodes(
          tx.children(selRoot),
          cmdEditor
        );
        const incoming = new Set(
          collectFootnoteIndexFromNodes(bodyNodes, cmdEditor).references.map(
            ([node]) => extractFootnoteRef(node)
          )
        );
        const remap = (
          nodes: readonly Descendant[],
          mapping: Map<string, string>
        ): Descendant[] =>
          nodes.map((node) => {
            if (!isElementNode(node)) return node;
            const ref =
              node.type === refType ||
              node.type === 'footnoteReference' ||
              node.type === 'footnoteDefinition'
                ? mapping.get(extractFootnoteRef(node))
                : undefined;
            return {
              ...node,
              ...(ref ? { ref } : {}),
              children: remap(node.children, mapping),
            };
          });
        const prepare = () => {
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
          return {
            body: remap(bodyNodes, mapping),
            definitions: remap(defNodes, mapping),
          };
        };
        const isSinglePlainPara = Boolean(
          bodyNodes.length === 1 &&
          isElementNode(bodyNodes[0]) &&
          bodyNodes[0].type === 'paragraph' &&
          !bodyNodes[0].listStyleType &&
          !bodyNodes[0].align &&
          bodyNodes[0].indent === undefined
        );

        const beforeSteps = tx.steps.length;
        tx.tags.add('paste');
        const cells =
          sel?.kind === 'node' &&
          sel.paths.every((path) => {
            const node = nodeGet(tx, path, selRoot);
            return (
              isElementNode(node) &&
              (node.type === 'tableCell' || node.type === 'tableCellHeader')
            );
          })
            ? sel.paths
            : [];
        const toInsert: Descendant[] = [];
        if (cells.length) {
          for (const path of cells) {
            const { body, definitions } = prepare();
            const cell = getNodeAtDoc(tx.getValue(), path, selRoot);
            if (!isElementNode(cell)) continue;
            if (body.length) {
              nodesReplaceChildren(tx, [], {
                at: path,
                count: cell.children.length,
                index: 0,
                root: selRoot,
              });
              nodesInsert(tx, body, { at: [...path, 0], root: selRoot });
            }
            toInsert.push(...definitions);
          }
          const point = pointsEnd(tx, cells.at(-1), selRoot);
          if (point) {
            tx.setSelection({ kind: 'text', anchor: point, focus: point });
          }
        } else {
          const { body, definitions } = prepare();
          const table =
            body.length === 1 &&
            isElementNode(body[0]) &&
            body[0].type === 'table'
              ? body[0]
              : null;
          const cellPath =
            sel?.kind === 'text' ? sel.anchor.path.slice(0, -2) : [];
          const target = cellPath.length
            ? getNodeAtDoc(tx.getValue(), cellPath, selRoot)
            : null;
          if (
            table &&
            isElementNode(target) &&
            target.type === 'tableCell' &&
            table.children.every(isElementNode)
          ) {
            const tablePath = cellPath.slice(0, -2);
            const rowIndex = cellPath.at(-2) ?? 0;
            const colIndex = cellPath.at(-1) ?? 0;
            let last = cellPath;
            for (const [dy, row] of table.children.entries()) {
              const rowPath = [...tablePath, rowIndex + dy];
              const current = getNodeAtDoc(tx.getValue(), rowPath, selRoot);
              if (!isElementNode(current)) {
                nodesInsert(tx, [row], {
                  at: [...tablePath, rowIndex + dy],
                  root: selRoot,
                });
                last = [...rowPath, row.children.length - 1];
                continue;
              }
              const count = Math.min(
                row.children.length,
                current.children.length - colIndex
              );
              if (count > 0) {
                nodesReplaceChildren(tx, [], {
                  at: rowPath,
                  count,
                  index: colIndex,
                  root: selRoot,
                });
              }
              nodesInsert(tx, row.children, {
                at: [...rowPath, colIndex],
                root: selRoot,
              });
              last = [...rowPath, colIndex + row.children.length - 1];
            }
            if (pathEquals(last, cellPath)) {
              const point = pointsEnd(tx, last, selRoot);
              if (point) {
                tx.setSelection({
                  kind: 'text',
                  anchor: point,
                  focus: point,
                });
              }
            } else {
              tx.setSelection({
                kind: 'grid',
                tablePath,
                anchorCell: [rowIndex, colIndex],
                focusCell: [last.at(-2) ?? 0, last.at(-1) ?? 0],
                anchorCellPath: cellPath,
                focusCellPath: last,
                ...(selRoot ? { root: selRoot } : {}),
              });
            }
          } else if (body.length) {
            sliceReplace(
              tx,
              {
                content: body,
                openEnd: isSinglePlainPara ? 1 : (slice.openEnd ?? 0),
                openStart: isSinglePlainPara ? 1 : (slice.openStart ?? 0),
              },
              {
                ...(input as unknown as Record<string, unknown>),
                root: selRoot,
              }
            );
          }
          toInsert.push(...definitions);
        }
        if (toInsert.length) {
          const nodes = tx.children(selRoot);
          const index = findEndMatterInsertIndex(nodes);
          if (!cells.length && index === nodes.length) {
            sliceReplace(
              tx,
              { content: toInsert, openEnd: 0, openStart: 0 },
              { at: { kind: 'node', paths: [] }, root: selRoot }
            );
          } else {
            nodesInsert(tx, toInsert, { at: [index], root: selRoot });
          }
        }
        return tx.steps.length > beforeSteps;
      }),
    ];
    if (Array.isArray(options.dataTransferFormats)) {
      for (const fmt of options.dataTransferFormats) {
        if (fmt) {
          plugins.push(
            provide(
              dataTransferFormatFacet,
              fmt as unknown as PluginDataTransferFormatDeclaration
            )
          );
        }
      }
    }
    appendComponentAndSlotPlugins(plugins, 'footnote', refType, options);
    return plugins;
  },
  key: 'footnote',
  options: defaultFootnoteOptions,
});

/** Headless plugin defining footnote definition blocks and HTML codecs. */
export const FootnoteDefinitionPlugin =
  defineBuiltinPlugin<FootnoteDefinitionPluginOptions>({
    build: ({ options }) => {
      const plugins: Plugin[] = [
        nodeSchema(
          {
            content: 'block+',
            contentMin: 1,
            defaultChild: 'paragraph',
            group: 'block',
            inline: false,
            properties: footnoteProperties,
            slice: { endMatter: true },
            type: 'footnoteDefinition',
          },
          'footnoteDefinition'
        ),
        provide(domElementSpecFacet, {
          renderer: (el) => ({
            attrs: {
              'data-editor-html-footnote-definition': extractFootnoteRef(el),
              'data-footnote-def': extractFootnoteId(el),
            },
            tag: 'div',
          }),
          type: 'footnoteDefinition',
        }),
        createFootnoteDefinitionHtmlRule(),
        createFootnoteDefinitionMarkdownRule(),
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
      appendComponentAndSlotPlugins(
        plugins,
        'footnoteDefinition',
        'footnoteDefinition',
        options
      );
      return plugins;
    },
    key: 'footnoteDefinition',
    options: defaultFootnoteDefinitionOptions,
  });

/** Configuration options for creating a page-scoped footnotes editor lens. */
export type PageFootnotesLensOptions = Readonly<{
  name?: string;
  readOnly?: boolean;
  root?: string;
}>;

type PageFootnotesEditorLens = EditorLensPort & {
  readonly capability: CapabilitySlot<Record<string, never>>;
  readonly capabilityId: symbol;
  readonly checkWrite: (draft: CommitDraft) => CommitAdmission;
  readonly definition: Readonly<{
    blocks: Readonly<{
      select: (
        blocks: readonly Descendant[],
        ctx: Readonly<{ root: string }>
      ) => readonly number[];
    }>;
    name: string;
    readOnly: boolean;
  }>;
  readonly name: string;
  readonly plugin: PluginNode & PluginHandle;
  readonly project: (
    nodes: readonly Descendant[],
    root?: string
  ) => readonly Descendant[];
  readonly projectTransaction: typeof wrapProjectedTransaction;
  readonly projectValue: (value: DocumentValue) => DocumentValue;
  readonly readOnly: boolean;
};

let nextFootnoteLensUid = 1;

/** Creates a read or edit lens projecting footnote definitions for the given refs. */
export function createPageFootnotesLens(
  refs: readonly string[],
  options?: PageFootnotesLensOptions
): PageFootnotesEditorLens;
/** Creates a page footnotes lens projecting footnote definitions from document nodes. */
export function createPageFootnotesLens(
  nodes: readonly Descendant[]
): PageFootnotesEditorLens & {
  readonly getDefinition: (id: string) => Descendant | null;
  readonly listIds: () => string[];
};
export function createPageFootnotesLens(
  refsOrNodes: readonly string[] | readonly Descendant[],
  options?: PageFootnotesLensOptions
): PageFootnotesEditorLens & {
  readonly getDefinition: (id: string) => Descendant | null;
  readonly listIds: () => string[];
} {
  const isRefs = refsOrNodes.length === 0 || typeof refsOrNodes[0] === 'string';
  const refOrder: string[] = isRefs
    ? Array.from(new Set(refsOrNodes as readonly string[]))
    : [];
  const refSet = new Set<string>(refOrder);
  const definitions = new Map<string, Descendant>();

  if (!isRefs) {
    const walk = (list: readonly Descendant[]) => {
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
    walk(refsOrNodes as readonly Descendant[]);
  }

  const targetRoot = options?.root ?? 'main';
  const lensName = options?.name ?? 'footnote:page';
  const isReadOnly = options?.readOnly === true;
  const uid = nextFootnoteLensUid;
  nextFootnoteLensUid += 1;

  const selectBlocks = (
    children: readonly Descendant[],
    ctx: Readonly<{ root: string }>
  ): readonly number[] => {
    if (refSet.size === 0 || ctx.root !== targetRoot) return [];
    const indexByRef = new Map<string, number>();
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      if (!isElementNode(child)) continue;
      const isDef = isFootnoteDefinitionType(child.type);
      const ref =
        typeof child.ref === 'string'
          ? child.ref
          : typeof child.footnoteId === 'string'
            ? child.footnoteId
            : null;
      if (!isDef || !ref || !refSet.has(ref) || indexByRef.has(ref)) continue;
      indexByRef.set(ref, i);
    }
    const indices: number[] = [];
    for (const ref of refOrder) {
      const idx = indexByRef.get(ref);
      if (idx !== undefined) {
        indices.push(idx);
      }
    }
    return indices;
  };

  const projectNodes = (
    nodes: readonly Descendant[],
    root = 'main'
  ): readonly Descendant[] => {
    const indices = selectBlocks(nodes, { root });
    return indices.map((idx) => nodes[idx]);
  };

  const projectValue = (value: DocumentValue): DocumentValue => {
    const nextChildren = projectNodes(value.children, 'main');
    let nextRoots: Record<string, readonly Descendant[]> | undefined;
    if (value.roots) {
      nextRoots = Object.create(null) as Record<string, readonly Descendant[]>;
      for (const key of Object.keys(value.roots)) {
        if (!isSafeObjectKey(key) || !Object.hasOwn(value.roots, key)) continue;
        nextRoots[key] = projectNodes(value.roots[key], key);
      }
    }
    return {
      children: nextChildren,
      ...(nextRoots ? { roots: nextRoots } : {}),
      ...(value.records ? { records: value.records } : {}),
      ...(value.meta ? { meta: value.meta } : {}),
    };
  };

  const checkWrite = (draft: CommitDraft): CommitAdmission => {
    if (
      isReadOnly &&
      !draft.steps.every((step) => step.kind === 'setSelection')
    ) {
      return { allow: false, reason: `lens-read-only:${lensName}` };
    }
    return { allow: true };
  };

  const definition = Object.freeze({
    blocks: Object.freeze({ select: selectBlocks }),
    name: lensName,
    readOnly: isReadOnly,
  });

  const capability: CapabilitySlot<Record<string, never>> = withReadProjection({
    createSessionState: () => ({
      beforeCommit: isReadOnly ? checkWrite : undefined,
      projectRead: (view: ReadView): ReadView => {
        const projected = projectValue({
          children: view.children,
          meta: view.meta,
          records: view.records,
          roots: view.roots,
        });
        return {
          ...view,
          children: projected.children,
          meta: projected.meta ?? {},
          records: projected.records ?? {},
          roots: projected.roots ?? {},
        };
      },
      state: {},
    }),
    hookMask: HOOK_PROJECT_READ | (isReadOnly ? HOOK_BEFORE_COMMIT : 0),
    id: Symbol(`platejs.vnext.footnote.lens.${lensName}.${uid}`),
    priority: 25,
  });

  const plugin = definePlugin({
    build: () => [provide(capabilityFacet, capability)],
    key: `lens:${lensName}:${uid}`,
  });

  const lens = {
    capability,
    capabilityId: capability.id,
    checkWrite,
    definition,
    getDefinition: (id: string) => definitions.get(id) ?? null,
    listIds: () => [...definitions.keys()],
    name: lensName,
    plugin,
    project: projectNodes,
    projectTransaction: wrapProjectedTransaction,
    projectValue,
    readOnly: isReadOnly,
  };
  Object.defineProperty(lens, SCOPE_VIEW_FACTORY, { value: createView });
  return lens;
}
