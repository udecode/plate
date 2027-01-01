import {
  type Block,
  blockOf,
  contributionFacet,
  decorationFacet,
  definePlugin,
  Delete,
  type Doc,
  domElementSpecFacet,
  draw,
  type Editor,
  editorOf,
  findAbove,
  getPluginViewStore,
  InsertBreak,
  isCollapsed,
  isElementNode,
  keymap,
  type NodeJSON,
  type NodeKey,
  nodeSchema,
  override,
  pluginStoreFacet,
  point,
  type Point,
  provide,
  rangeOf,
  renderStaticFacet,
  replace,
  select,
  selectionOf,
  setProps,
  span,
  type Span,
  textOf,
  type Transaction,
  type ViewScope,
  widthOf,
} from '../../core';
import {
  type BaseDetailsViewState,
  detailsChildBlocks,
  type DetailsElement,
  type DetailsHeadingLevel,
  detailsInsert,
  detailsIsOpen,
  type DetailsPluginOptions,
  detailsReveal,
  detailsSetOpen,
  type DetailsSummaryElement,
  type DetailsTargetOptions,
  detailsToggle,
  detailsToggleOpen,
  detailsUnwrap,
  detailsUpsert,
  detailsWrap,
  firstSummaryChild,
  unwrapDetailsBlockInTx,
} from './commands';

export {
  detailsInsert,
  detailsIsOpen,
  detailsReveal,
  detailsSetOpen,
  detailsToggle,
  detailsToggleOpen,
  detailsUnwrap,
  detailsUpsert,
  detailsWrap,
  type BaseDetailsViewState,
  type DetailsElement,
  type DetailsHeadingLevel,
  type DetailsPluginOptions,
  type DetailsSummaryElement,
  type DetailsTargetOptions,
};

const defaultDetailsOptions: DetailsPluginOptions = {};
const known =
  /*#__PURE__*/
  new WeakMap<NodeJSON, boolean>();
/** Whether there are details in a node. Most nodes of a document are the ones that it had before an edit. */
function hasDetails(node: NodeJSON): boolean {
  if (!isElementNode(node)) return false;
  const has =
    known.get(node) ??
    (node.type === 'details' || node.children.some(hasDetails));
  known.set(node, has);
  return has;
}
const seen =
  /*#__PURE__*/
  new WeakMap<ViewScope, Readonly<{ doc: Doc; keys: readonly NodeKey[] }>>();
/** The details that a view shows, in order. After an edit, only the blocks that it changed are read. */
function detailsIn(doc: Doc, scope: ViewScope) {
  const was = seen.get(scope);
  if (was?.doc === doc) return was.keys;
  const found = new Set(was?.keys);
  for (const root of [undefined, ...doc.roots()]) {
    const placeOf = (index: number) =>
      doc.point([index], 0, root)?.pos ?? doc.size(root);
    const runs = was
      ? doc.splices(was.doc, root).map((run) => run.slice(2))
      : [[0, Infinity]];
    for (const [start = 0, end = 0] of runs) {
      const changed = span(placeOf(start), placeOf(end), root);
      const nodes = doc.nodes(changed)[Symbol.iterator]();
      for (let step = nodes.next(); !step.done;) {
        const [key, , node] = step.value;
        if (node.type === 'details') found.add(key);
        step = nodes.next(!hasDetails(node));
      }
    }
  }
  const keys = [...found]
    .flatMap((key) => {
      const { at, value } = doc.node(key) ?? {};
      return at && value?.type === 'details' ? { at, key } : [];
    })
    .sort(({ at: { pos: a, root: of = '' } }, { at: { pos: b, root = '' } }) =>
      of === root ? a - b : of < root ? -1 : 1
    )
    .map(({ key }) => key);
  seen.set(scope, { doc, keys });
  return keys;
}

/** Headless plugin defining the summary child node of a details block. */
export const DetailsSummaryPlugin =
  /*#__PURE__*/
  definePlugin<DetailsPluginOptions>({
    build: ({ options }) => [
      ...nodeSchema(
        {
          content: '(text|inline)*',
          group: '',
          properties: {
            level: { kind: 'number' },
          },
          selectable: false,
          type: 'summary',
        },
        'detailsSummary'
      ),
      provide(domElementSpecFacet, {
        renderer: () =>
          draw({
            attrs: { 'data-details-summary': 'true' },
            tag: 'div',
          }),
        type: 'summary',
      }),
      provide(renderStaticFacet, {
        options,
        render: (_node, childrenHtml) => `<summary>${childrenHtml}</summary>`,
        type: 'summary',
      }),
    ],
    key: 'detailsSummary',
    options: { ...defaultDetailsOptions, type: 'summary' },
  });

/** Headless plugin providing collapsible details toggle blocks and state. */
export const DetailsPlugin =
  /*#__PURE__*/
  definePlugin<DetailsPluginOptions>({
    build: ({ options }) => [
      ...nodeSchema(
        {
          content: 'summary block*',
          group: 'block',
          type: 'details',
        },
        'details'
      ),
      // Avoid native <details> inside contenteditable="true" where Chrome blocks cross-item selection.
      provide(domElementSpecFacet, {
        renderer: (el) =>
          draw({
            attrs: {
              'data-details-element': 'true',
              'data-open': el.open === true ? 'true' : 'false',
            },
            tag: 'div',
          }),
        type: 'details',
      }),
      provide(renderStaticFacet, {
        options,
        render: (_node, childrenHtml) => `<details>${childrenHtml}</details>`,
        type: 'details',
      }),
      provide(pluginStoreFacet, {
        initialState: () => ({
          openKeys: new Set<NodeKey | string>(),
        }),
        initialViewState: () => ({
          openKeys: new Set<NodeKey | string>(),
        }),
        key: 'details',
      }),
      provide(decorationFacet, {
        pluginKey: 'details',
        *folds(state, scope) {
          for (const [i, key] of detailsIn(state.doc, scope).entries()) {
            const { at, value } = state.doc.node(key) ?? {};
            if (!at || !value || !isElementNode(value)) continue;
            const [summary, ...body] = value.children;
            if (!body.length || detailsIsOpen(scope, key)) continue;
            const from = at.pos + 1 + widthOf(state, summary);
            const to = at.pos + widthOf(state, value) - 1;
            yield {
              // A static export has other node keys, and a position would name another block after each letter above it.
              key: `details-collapse:${i}`,
              range: span(from, to, at.root),
            };
          }
        },
        observe: ({ refresh, scope }) =>
          getPluginViewStore(scope, 'details').subscribe(() => refresh([])),
      }),
      provide(contributionFacet, {
        id: 'dom.revealTarget',
        pluginKey: 'details',
        value: (
          editor: Editor,
          target: Point | Span,
          view: Editor | ViewScope = editor
        ) => detailsReveal(view, target),
      }),
      provide(contributionFacet, {
        id: 'block.insertAnchor',
        pluginKey: 'details',
        value: (tx: Transaction, cur: Block): Block | null => {
          if (cur.node.type !== 'summary') return null;
          const details = findAbove(tx, 'details', point(cur.start, cur.root));
          if (!details) return null;
          return detailsIsOpen(editorOf(tx), details.key) ? null : details;
        },
      }),
      override(InsertBreak, ({ input, next, tx }) => {
        const range = rangeOf(selectionOf(tx));
        if (!range || !isCollapsed(range)) return next(input);

        const details = findAbove(tx, 'details', range.anchor);
        if (!details) return next(input);

        const editor = editorOf(tx);
        const summary = firstSummaryChild(tx, details);
        const isInSummary =
          summary !== null &&
          range.anchor.pos >= summary.start &&
          range.anchor.pos <= summary.end;

        if (isInSummary && summary) {
          if (!detailsIsOpen(editor, details.key)) {
            const afterPos = details.end + 1;
            replace(tx, afterPos, afterPos, details.root, [
              { children: [], type: 'paragraph' },
            ]);
            select(tx, point(afterPos + 1, details.root));
            return true;
          }

          if (range.anchor.pos === summary.end) {
            const children = detailsChildBlocks(tx, details);
            const firstBody = children[1];
            if (firstBody) {
              select(tx, point(firstBody.start, details.root));
            } else {
              const insertAt = summary.end + 1;
              replace(tx, insertAt, insertAt, details.root, [
                { children: [], type: 'paragraph' },
              ]);
              select(tx, point(insertAt + 1, details.root));
            }
            return true;
          }
          return next(input);
        }

        const currentBlock = blockOf(tx, range.anchor);
        const children = detailsChildBlocks(tx, details);
        const lastChild = children.at(-1);
        if (
          currentBlock &&
          lastChild &&
          currentBlock.key === lastChild.key &&
          children.length > 1 &&
          textOf(tx, currentBlock.key) === '' &&
          range.anchor.pos === currentBlock.end
        ) {
          const afterPos = details.end + 1;
          replace(tx, afterPos, afterPos, details.root, [
            { children: [], type: 'paragraph' },
          ]);
          select(tx, point(afterPos + 1, details.root));
          return true;
        }

        return next(input);
      }),
      override(Delete, ({ input, next, tx }) => {
        const range = rangeOf(selectionOf(tx));
        if (!range || !isCollapsed(range)) return next(input);

        const details = findAbove(tx, 'details', range.anchor);
        if (!details) return next(input);

        const summary = firstSummaryChild(tx, details);
        const isBackward = input.backward;

        if (isBackward && summary && range.anchor.pos === summary.start) {
          unwrapDetailsBlockInTx(tx, details);
          return true;
        }

        const children = detailsChildBlocks(tx, details);
        const firstBody = children[1];
        if (
          isBackward &&
          summary &&
          firstBody &&
          range.anchor.pos === firstBody.start
        ) {
          select(tx, point(summary.end, details.root));
          return true;
        }

        return next(input);
      }),
      keymap('details', {
        resetSummaryHeading: {
          handler: ({ editor: scEditor }: { readonly editor: Editor }) => {
            const range = rangeOf(selectionOf(scEditor));
            if (!range) return false;
            const summary = findAbove(scEditor, 'summary', range.anchor);
            if (!summary) return false;
            if (summary.node.level !== undefined) {
              scEditor.update((tx) => {
                setProps(tx, summary.key, { level: null });
              });
            }
            return true;
          },
          keys: ['mod+alt+digit0', 'mod+shift+digit0'],
          priority: 20,
        },
        toggleOpen: {
          handler: ({ editor: scEditor }: { readonly editor: Editor }) => {
            const range = rangeOf(selectionOf(scEditor));
            if (!range) return false;
            const details = findAbove(scEditor, 'details', range.anchor);
            if (!details) return false;
            const summary = firstSummaryChild(scEditor, details);
            if (
              !summary ||
              range.anchor.pos < summary.start ||
              range.anchor.pos > summary.end
            ) {
              return false;
            }
            detailsToggleOpen(scEditor, details.key);
            return true;
          },
          keys: ['mod+enter'],
          priority: 20,
        },
      }),
    ],
    key: 'details',
    options: defaultDetailsOptions,
    requires: [DetailsSummaryPlugin],
  });
