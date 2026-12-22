import {
  type CompiledSchema,
  definePlugin as _defineCorePlugin,
  type Editor,
  type ElementNode,
  isElementNode,
  type Path,
  pathEquals,
  type Transaction,
} from '../../core';
import { normalizeParagraphTabStops } from '../basic-styles/paragraph';
import { getSelectionRoot } from '../basic-styles/selection';
import {
  createIndentTxActions,
  indentSchemaTargets,
  type BlockCorrection,
  lockedIndentTarget,
  indentTargetTypes,
  inListFamily,
  isIndentListBlock,
  indentSiblings,
} from './indent-commands';
import {
  activateListHtmlIfPresent,
  num,
  resolveIndentOptions,
} from './indent-options';
import { readListMarker } from './numbering';

/** Core plugin for block indentation and first-line indent properties. */
export const BaseIndentPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    commands: ({ editor, state }) => {
      const run =
        <TArgs extends readonly unknown[]>(
          pick: (
            actions: ReturnType<typeof createIndentTxActions>
          ) => (...args: TArgs) => boolean
        ) =>
        (...args: TArgs): boolean => {
          let ok = false;
          const committed = editor.tx((tx) => {
            ok = pick(createIndentTxActions(tx, state.snapshot()))(...args);
          });
          return committed !== null && ok;
        };

      return {
        clear: run((a) => a.clear),
        decrease: run((a) => a.decrease),
        increase: run((a) => a.increase),
        indent: run((a) => a.indent),
        outdent: run((a) => a.outdent),
        set: run((a) => a.set),
        setParagraphIndent: run((a) => a.setParagraphIndent),
        setTabStops: run((a) => a.setTabStops),
      };
    },
    inject: {
      nodeProps: {
        nodeKey: 'indent',
        styleKey: 'marginInlineStart',
        transformNodeValue: ({
          nodeValue,
          store,
        }: {
          nodeValue: number;
          store: { get: () => unknown };
        }) => {
          const { unit, offset } = resolveIndentOptions(store.get());
          return String(nodeValue * offset) + unit;
        },
      },
    },
    nodeProps: {
      transformProps: ({
        editor,
        element,
        options,
        schema,
      }: {
        readonly editor?: Editor;
        readonly element?: ElementNode;
        readonly options?: Record<string, unknown>;
        readonly schema?: CompiledSchema;
      }) => {
        if (!element) return undefined;
        const { offset, unit } = resolveIndentOptions(options);
        const indentLevel =
          typeof element.indent === 'number' && element.indent > 0
            ? element.indent
            : 0;
        const indentStart =
          typeof element.indentStart === 'number' &&
          Number.isFinite(element.indentStart)
            ? element.indentStart
            : undefined;
        const indentEnd =
          typeof element.indentEnd === 'number' &&
          Number.isFinite(element.indentEnd)
            ? element.indentEnd
            : undefined;
        const firstLineIndent =
          typeof element.firstLineIndent === 'number' &&
          Number.isFinite(element.firstLineIndent) &&
          element.firstLineIndent !== 0
            ? element.firstLineIndent
            : undefined;
        if (
          indentLevel === 0 &&
          indentStart === undefined &&
          indentEnd === undefined &&
          firstLineIndent === undefined
        ) {
          return undefined;
        }
        const activeSchema = editor?.kit?.schema ?? schema;
        const hasBlockChild = element.children.some(
          (child) => isElementNode(child) && !activeSchema?.isInline(child.type)
        );
        const startPx =
          indentStart !== undefined
            ? `${indentStart}${unit}`
            : indentLevel > 0
              ? `${indentLevel * offset}${unit}`
              : undefined;
        return {
          ...(indentLevel > 0 ? { 'data-indent': String(indentLevel) } : {}),
          style: {
            ...(startPx
              ? {
                  marginInlineStart: startPx,
                }
              : {}),
            ...(indentEnd !== undefined
              ? { marginInlineEnd: `${indentEnd}${unit}` }
              : {}),
            ...(firstLineIndent !== undefined &&
            !activeSchema?.isInline(element.type) &&
            !hasBlockChild
              ? { textIndent: `${firstLineIndent}${unit}` }
              : {}),
          },
        };
      },
    },
    activate: ({ editor }) => {
      const ed = editor as Editor;
      if (ed.kit.pluginsByKey.has('list')) return undefined;
      return activateListHtmlIfPresent(ed, readListMarker);
    },
    key: 'indent',
    initialState: { indentMax: null, offset: 24, unit: 'px' },
    targetPlugins: ['paragraph'],
    schema: ({
      options,
      plugins,
    }: {
      options: Record<string, unknown>;
      plugins: {
        options: (key: string) => Record<string, unknown> | undefined;
      };
    }) => ({
      properties: {
        indent: {
          placement: 'element',
          target: {
            kind: 'types',
            types: indentSchemaTargets(options, plugins.options('list')),
          },
          value: {
            kind: 'number',
            validate: (v: number) => Number.isSafeInteger(v) && v > 0,
          },
        },
        indentStart: { kind: 'number' },
        indentEnd: { kind: 'number' },
        firstLineIndent: { kind: 'number' },
        tabStops: {
          kind: 'array',
          validate: (v: unknown[]) =>
            normalizeParagraphTabStops(v).length === v.length,
        },
      },
    }),
    corrections: [
      {
        correct: ({ editor, node, path, tx, root }: BlockCorrection) => {
          if (
            !isElementNode(node) ||
            typeof node.indent !== 'number' ||
            lockedIndentTarget(node)
          ) {
            return;
          }
          const { indentMax } = resolveIndentOptions(
            editor.kit.pluginsByKey.get('indent')?.options
          );
          if (
            node.indent <= indentMax ||
            !indentTargetTypes(
              editor.kit.pluginsByKey.get('indent')?.options ?? {}
            ).includes(node.type)
          ) {
            return;
          }
          const name = typeof root === 'string' ? root : undefined;
          if (!inListFamily(tx, node, path, name)) {
            tx.setNodeProps(path, { indent: indentMax || undefined }, name);
          }
        },
      },
    ],
    shortcuts: {
      Tab: ({ editor }: { editor: Editor }) => handleIndentKey(editor, false),
      'Shift+Tab': ({ editor }: { editor: Editor }) =>
        handleIndentKey(editor, true),
    },
    update: ({ store, tx }) =>
      createIndentTxActions(tx as Transaction, () =>
        (store as { get: () => unknown }).get()
      ),
  }).extend(() => ({
    commands: ({ around }) => [
      around('delete', ({ editor, input, next }) => {
        const sel = editor.read.selection();
        if (
          input?.direction === 'forward' ||
          sel?.kind !== 'text' ||
          sel.anchor.offset ||
          sel.focus.offset ||
          !pathEquals(sel.anchor.path, sel.focus.path)
        ) {
          return next();
        }
        const path = sel.anchor.path.slice(0, -1);
        const block = editor.read.node(path, sel.root);
        if (
          !block ||
          !isElementNode(block) ||
          isIndentListBlock(block) ||
          (!block.indent && !block.indentStart) ||
          !pathEquals(
            editor.read.points.start(path, sel.root)?.path ?? [],
            sel.anchor.path
          )
        ) {
          return next();
        }
        return editor.tx((tx) =>
          createIndentTxActions(
            tx,
            editor.kit.pluginsByKey.get('indent')?.options
          ).decrease()
        );
      }),
    ],
  }));

export const handleIndentKey = (editor: Editor, backwards: boolean) => {
  const sel = editor.read.selection();
  if (!sel || sel.kind !== 'text') return false;
  const root = getSelectionRoot(sel);
  const blocks = editor.read.nodes.blocks({ at: sel, mode: 'lowest', root });
  if (
    blocks.some(([node]) => isElementNode(node) && node.type === 'codeBlock')
  ) {
    return false;
  }
  const targets = indentTargetTypes(
    editor.kit.pluginsByKey.get('indent')?.options ?? {}
  );
  const quote = editor.kit.pluginsByKey.get('blockquote');
  const canLift = Boolean(
    quote?.handle.spec.contributions?.some(
      (c) =>
        (c as { readonly point?: { readonly id?: string } })?.point?.id ===
        'indent.blockquote-lift'
    )
  );
  const selected = blocks.filter(
    ([node]) =>
      isElementNode(node) &&
      (targets.includes(node.type) ||
        node.type === 'summary' ||
        isIndentListBlock(node))
  );
  if (!selected.length) return false;
  editor.tx((tx) => {
    const actions = createIndentTxActions(
      tx,
      editor.plugin(BaseIndentPlugin).store.get()
    );
    const lifted = new Map<string, Path>();
    const visited = new Set<string>();
    for (const [block, path] of selected) {
      if (!isElementNode(block) || visited.has(path.join(','))) continue;
      const listed = isIndentListBlock(block);
      const depth = Math.max(1, num(block.indent));
      const parentPath = path.slice(0, -1);
      const parent = parentPath.length
        ? tx.nodes.get(parentPath, root)?.[0]
        : undefined;
      const lift =
        backwards &&
        canLift &&
        parent &&
        isElementNode(parent) &&
        parent.type === 'blockquote' &&
        depth === 1;
      if (lift) lifted.set(parentPath.join(','), parentPath);
      if (backwards && listed && depth === 1 && !lift) continue;
      if (listed) {
        const siblings = indentSiblings(tx, path, root);
        for (let i = (path.at(-1) ?? 0) + 1; i < siblings.length; i++) {
          const child = siblings[i];
          if (!isElementNode(child) || num(child.indent) <= depth) break;
          visited.add([...parentPath, i].join(','));
        }
      }
      if (backwards) actions.decrease({ at: path, root });
      else actions.increase({ at: path, root });
    }
    for (const at of [...lifted.values()].reverse()) {
      tx.nodes.unwrap({ at, root });
    }
  });
  return true;
};
